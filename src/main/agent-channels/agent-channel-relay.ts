import { channelKeyId } from '../../shared/agent-channels/channel-provider'
import { AgentChannelForwarder } from './agent-channel-forwarder'
import { agentChannelRelayRoute } from './agent-channel-relay-route'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import {
  isAgentChannelProtocol,
  orderAgentChannelCandidates,
  type AgentChannel,
  type AgentChannelProtocol,
  type AgentChannelSettings
} from '../../shared/agent-channels/agent-channel-types'
import type {
  AgentChannelHealth,
  AgentChannelRelayStatus,
  AgentChannelStats
} from '../../shared/agent-channels/agent-channel-status'
import { presentsRelayToken, readRequestBody, relayErrorBody } from './agent-channel-http'
import { checkAgentChannelHealth, type FetchLike } from './agent-channel-health'
import { AgentChannelLedger } from './agent-channel-ledger'
import { dumpRelayRequest } from './agent-channel-request-dump'
import { standardResponsesRequest } from './agent-channel-responses-lite'

export type AgentChannelRelayDeps = {
  fetch: FetchLike
  readKey: (id: string) => Promise<string | null>
  keyIds: () => Promise<Set<string>>
  recordResponse?: (channel: AgentChannel, id: string) => void
  loadStats?: () => Promise<Record<string, AgentChannelStats>>
  saveStats?: (stats: Record<string, AgentChannelStats>) => Promise<void>
  now?: () => number
  headerTimeoutMs?: number
}

/** Loopback relay agents point at; forwards each request to the first healthy channel. */
export class AgentChannelRelay {
  private server: Server | null = null
  private listeningPort: number | null = null
  private error: string | undefined
  private settings: AgentChannelSettings = {}
  private readonly now: () => number
  private readonly forwarder: AgentChannelForwarder
  private readonly ledger: AgentChannelLedger

  constructor(private readonly deps: AgentChannelRelayDeps) {
    this.now = deps.now ?? Date.now
    this.ledger = new AgentChannelLedger({
      loadStats: deps.loadStats,
      saveStats: deps.saveStats,
      now: this.now
    })
    this.forwarder = new AgentChannelForwarder(deps, this.ledger, this.now)
  }

  async apply(settings: AgentChannelSettings): Promise<void> {
    for (const old of this.settings.agentChannels ?? []) {
      const next = settings.agentChannels?.find((row) => row.id === old.id)
      if (
        !next ||
        channelKeyId(old) !== channelKeyId(next) ||
        old.baseUrl !== next.baseUrl ||
        old.enabled !== next.enabled ||
        old.authStyle !== next.authStyle
      ) {
        this.clearCooldown(old.id)
      }
    }
    this.settings = settings
    await this.ledger.load()
    const relay = settings.agentChannelRelay
    const wantPort = relay?.enabled ? relay.port : null
    if (this.server && this.listeningPort === wantPort) {
      return
    }
    await this.stop()
    if (wantPort !== null) {
      await this.listen(wantPort)
    }
  }

  private listen(port: number): Promise<void> {
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((error) => {
        console.warn('[agent-channels] relay request failed', error)
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' })
        }
        res.end()
      })
    })
    // Agent turns stream for minutes; node's default request timeout would cut them.
    server.requestTimeout = 0
    this.server = server
    return new Promise((resolve) => {
      server.once('error', (error: NodeJS.ErrnoException) => {
        this.error = error.code === 'EADDRINUSE' ? `Port ${port} is already in use` : error.message
        this.server = null
        this.listeningPort = null
        resolve()
      })
      server.listen(port, '127.0.0.1', () => {
        this.error = undefined
        this.listeningPort = port
        resolve()
      })
    })
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.listeningPort = null
    if (server) {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  async dispose(): Promise<void> {
    await this.stop()
    await this.ledger.flush()
  }

  async status(): Promise<AgentChannelRelayStatus> {
    await this.ledger.load()
    const keys = await this.deps.keyIds()
    const now = this.now()
    const channels: AgentChannelRelayStatus['channels'] = {}
    for (const channel of this.settings.agentChannels ?? []) {
      const until = this.ledger.cooldownUntil(channel.id)
      const health = this.ledger.health.get(channel.id)
      channels[channel.id] = {
        hasKey: keys.has(channelKeyId(channel)),
        ...(until > now ? { cooldownUntil: until } : {}),
        stats: this.ledger.statsFor(channel.id),
        ...(health ? { health } : {})
      }
    }
    return {
      running: this.listeningPort !== null,
      ...(this.listeningPort !== null ? { port: this.listeningPort } : {}),
      ...(this.error ? { error: this.error } : {}),
      lastServed: { ...this.ledger.lastServed },
      channels
    }
  }

  resetStats(id?: string): void {
    this.ledger.reset(id)
  }

  clearCooldown(id: string): void {
    this.forwarder.compatibility.clear(id)
    this.ledger.clearCooldown(id)
  }

  /** Ready channels in order, then cooling ones soonest-first so a fully cooled pool still serves. */
  private attemptOrder(
    protocol: AgentChannelProtocol,
    settings: AgentChannelSettings
  ): AgentChannel[] {
    const relay = settings.agentChannelRelay
    if (!relay) {
      return []
    }
    const ordered = orderAgentChannelCandidates(settings.agentChannels ?? [], relay, protocol)
    const now = this.now()
    const until = (c: AgentChannel): number => this.ledger.cooldownUntil(c.id)
    const ready = ordered.filter((c) => until(c) <= now)
    const cooling = ordered.filter((c) => until(c) > now).sort((a, b) => until(a) - until(b))
    return [...ready, ...cooling]
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const match = /^\/([a-z]+)(\/.*)?$/.exec(req.url ?? '/')
    const protocol = isAgentChannelProtocol(match?.[1]) ? match[1] : null
    const reply = (status: number, message: string): void => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(relayErrorBody(protocol, message, status))
    }
    const settings = this.settings
    const relay = settings.agentChannelRelay
    if (!protocol || !relay) {
      reply(404, 'Unknown Orca relay route')
      return
    }
    if (!presentsRelayToken(req, relay.token)) {
      reply(401, 'Invalid Orca relay token')
      return
    }
    let body: Buffer
    try {
      body = await readRequestBody(req)
    } catch (error) {
      reply(413, error instanceof Error ? error.message : 'Request body could not be read')
      return
    }
    dumpRelayRequest(req, body)
    if (protocol === 'openai') {
      body = standardResponsesRequest(body, req.headers) ?? body
    }
    const route = agentChannelRelayRoute(match?.[2] || '/')
    if (!route) {
      reply(400, 'Invalid channel route')
      return
    }
    const { channelId, path } = route
    if (protocol === 'openai' && /^\/(?:v1\/)?chat\/completions(?:[/?]|$)/i.test(path)) {
      reply(400, 'This channel uses OpenAI Responses. Chat Completions is unsupported.')
      return
    }
    if (
      protocol === 'gemini' &&
      !/^\/v1beta\/models(?:\/[\w.-]+:(?:generateContent|streamGenerateContent|countTokens))?(?:\?.*)?$/.test(
        path
      )
    ) {
      reply(400, 'Invalid Gemini request path')
      return
    }
    const candidates =
      channelId !== undefined
        ? (settings.agentChannels ?? []).filter(
            (channel) =>
              channel.id === channelId && channel.enabled && channel.protocol === protocol
          )
        : this.attemptOrder(protocol, settings)
    if (!candidates.length) {
      reply(
        503,
        channelId !== undefined
          ? 'The locked channel is disabled or missing. Select Follow preferred channel or another model in this chat.'
          : `No enabled ${protocol} channel is configured in Orca`
      )
      return
    }
    await this.forwarder.send(
      req,
      res,
      path,
      body,
      candidates,
      relay.cooldownSeconds,
      channelId === undefined && relay.mode === 'failover' && candidates.length > 1,
      reply
    )
  }

  async test(id: string): Promise<AgentChannelHealth> {
    const channel = (this.settings.agentChannels ?? []).find((c) => c.id === id)
    if (!channel) {
      return { ok: false, error: 'Channel not found', checkedAt: this.now() }
    }
    const key = await this.deps.readKey(channelKeyId(channel))
    const health = key
      ? await checkAgentChannelHealth(channel, key, this.deps.fetch, this.now)
      : { ok: false, error: 'No API key saved', checkedAt: this.now() }
    this.ledger.recordHealth(id, health)
    return health
  }
}
