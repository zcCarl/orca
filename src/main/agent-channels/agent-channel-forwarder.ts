import { channelKeyId } from '../../shared/agent-channels/channel-provider'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  agentChannelUpstreamUrl,
  mapAgentChannelModel,
  type AgentChannel
} from '../../shared/agent-channels/agent-channel-types'
import {
  AgentChannelCompatibility,
  rejectedModel,
  routingModel
} from './agent-channel-compatibility'
import type { AgentChannelRelayDeps } from './agent-channel-relay'
import type { AgentChannelLedger } from './agent-channel-ledger'
import {
  UpstreamFailure,
  agentChannelAuthHeaders,
  failoverFailure,
  forwardedRequestHeaders,
  forwardedResponseHeaders,
  pipeUpstreamResponse,
  rewriteRequestModel,
  shouldFailover
} from './agent-channel-http'

function connectionRefused(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  const cause = error.cause instanceof Error ? error.cause : error
  return (
    'code' in cause &&
    [
      'ECONNREFUSED',
      'ENOTFOUND',
      'EAI_AGAIN',
      'UND_ERR_CONNECT_TIMEOUT',
      'ENETUNREACH',
      'EHOSTUNREACH'
    ].includes(String(cause.code))
  )
}

export class AgentChannelForwarder {
  readonly compatibility: AgentChannelCompatibility
  private readonly recovering = new Set<string>()
  constructor(
    private readonly deps: AgentChannelRelayDeps,
    private readonly ledger: AgentChannelLedger,
    private readonly now: () => number
  ) {
    this.compatibility = new AgentChannelCompatibility(deps.fetch, now)
  }

  async send(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    body: Buffer,
    candidates: AgentChannel[],
    cooldownSeconds: number,
    auto: boolean,
    reply: (status: number, message: string) => void
  ): Promise<void> {
    const abort = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) {
        abort.abort()
      }
    })
    if (res.destroyed) {
      return
    }
    const model =
      auto && candidates[0]?.protocol === 'openai'
        ? routingModel(body, req.headers['content-type'])
        : undefined
    let incompatible = false
    let lastFailure: UpstreamFailure | null = null
    for (const [index, channel] of candidates.entries()) {
      if (abort.signal.aborted) {
        return
      }
      const until = this.ledger.cooldownUntil(channel.id)
      const probe = auto && until > 0
      if (probe && this.recovering.has(channel.id)) {
        continue
      }
      if (probe) {
        this.recovering.add(channel.id)
      }
      try {
        const key = await this.deps.readKey(channelKeyId(channel))
        if (!key) {
          throw new UpstreamFailure('No API key saved for this channel')
        }
        if (model && !(await this.compatibility.accepts(channel, key, model))) {
          incompatible = true
          continue
        }
        if (abort.signal.aborted) {
          return
        }
        if (index > 0 && (lastFailure || incompatible)) {
          this.ledger.noteFailover(channel.id)
        }
        await this.forward(channel, req, path, body, res, abort.signal, key, auto)
        return
      } catch (error) {
        if (abort.signal.aborted) {
          return
        }
        if (res.headersSent) {
          res.destroy()
          return
        }
        lastFailure =
          error instanceof UpstreamFailure
            ? error
            : new UpstreamFailure(error instanceof Error ? error.message : String(error))
        if (lastFailure.response && [400, 404, 422].includes(lastFailure.response.status)) {
          this.ledger.recordFailure(channel, lastFailure.message, lastFailure.status, 0)
          incompatible = true
          continue
        }
        this.ledger.recordFailure(channel, lastFailure.message, lastFailure.status, cooldownSeconds)
        if (lastFailure.ambiguous && req.method !== 'GET' && req.method !== 'HEAD') {
          break
        }
      } finally {
        if (probe) {
          this.recovering.delete(channel.id)
        }
      }
    }
    if (abort.signal.aborted) {
      return
    }
    if (!lastFailure && incompatible) {
      reply(
        400,
        'No enabled channel lists the requested model. Choose a compatible model or configure a model mapping.'
      )
      return
    }
    const last = lastFailure?.response
    if (last) {
      res.writeHead(last.status, forwardedResponseHeaders(last.headers))
      res.end(last.body)
      return
    }
    reply(502, `Channel request failed: ${lastFailure?.message ?? 'unknown error'}`)
  }

  private async request(
    channel: AgentChannel,
    req: IncomingMessage,
    path: string,
    body: Buffer,
    signal: AbortSignal,
    key: string
  ): Promise<Response> {
    const headers = { ...forwardedRequestHeaders(req), ...agentChannelAuthHeaders(channel, key) }
    if (channel.protocol === 'gemini') {
      const url = new URL(path, 'http://localhost')
      for (const name of new Set(url.searchParams.keys())) {
        if (name.toLowerCase() === 'key') {
          url.searchParams.delete(name)
        }
      }
      path =
        url.pathname.replace(
          /\/models\/([\w.-]+):/,
          (_, model: string) =>
            `/models/${encodeURIComponent(mapAgentChannelModel(model, channel))}:`
        ) + url.search
    }
    const method = req.method ?? 'GET'
    const payload =
      method === 'GET' || method === 'HEAD'
        ? undefined
        : channel.protocol === 'gemini'
          ? body
          : rewriteRequestModel(body, channel, headers['content-type'] ?? '')
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), this.deps.headerTimeoutMs ?? 180_000)
    try {
      return await this.deps.fetch(agentChannelUpstreamUrl(channel.baseUrl, path), {
        method,
        redirect: 'error',
        headers,
        ...(payload ? { body: new Uint8Array(payload) } : {}),
        signal: AbortSignal.any([signal, timeout.signal])
      })
    } catch (error) {
      throw new UpstreamFailure(
        timeout.signal.aborted
          ? 'Timed out waiting for the channel'
          : error instanceof Error
            ? error.message
            : String(error),
        undefined,
        undefined,
        !connectionRefused(error)
      )
    } finally {
      // The header deadline must not abort an already streaming response.
      clearTimeout(timer)
    }
  }

  private async forward(
    channel: AgentChannel,
    req: IncomingMessage,
    path: string,
    body: Buffer,
    res: ServerResponse,
    signal: AbortSignal,
    key: string,
    auto: boolean
  ): Promise<void> {
    const started = this.now()
    const response = await this.request(channel, req, path, body, signal, key)
    if (shouldFailover(response.status)) {
      throw await failoverFailure(response)
    }
    if (auto && [400, 404, 422].includes(response.status)) {
      const failure = await failoverFailure(response)
      const buffered = failure.response
      if (buffered && rejectedModel(buffered.body)) {
        throw failure
      }
      if (buffered) {
        res.writeHead(buffered.status, forwardedResponseHeaders(buffered.headers))
        res.end(buffered.body)
        this.ledger.recordServed(channel, this.now() - started)
        this.ledger.recordOutcome(channel, `HTTP ${buffered.status}`, {
          inputTokens: 0,
          outputTokens: 0
        })
        return
      }
    }
    this.ledger.recordServed(channel, this.now() - started)
    const outcome = await pipeUpstreamResponse(response, res)
    this.ledger.recordOutcome(channel, outcome.error, outcome.usage)
    if (
      !outcome.error &&
      outcome.responseId &&
      (outcome.usage.inputTokens || outcome.usage.outputTokens)
    ) {
      this.deps.recordResponse?.(channel, outcome.responseId)
    }
  }
}
