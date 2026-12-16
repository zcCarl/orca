import {
  agentChannelUpstreamUrl,
  mapAgentChannelModel,
  isRecord,
  type AgentChannel
} from '../../shared/agent-channels/agent-channel-types'
import type {
  AgentChannelEndpointProbe,
  AgentChannelHealth
} from '../../shared/agent-channels/agent-channel-status'
import { agentChannelAuthHeaders } from './agent-channel-http'

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** Time to any HTTP answer from each endpoint; an error status still means it is reachable. */
export async function probeAgentChannelEndpoints(
  urls: readonly string[],
  fetch: FetchLike,
  now: () => number
): Promise<AgentChannelEndpointProbe[]> {
  return Promise.all(
    urls.map(async (url) => {
      const started = now()
      try {
        const response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(8000) })
        await response.body?.cancel().catch(() => undefined)
        return { url, ok: true, status: response.status, latencyMs: now() - started }
      } catch (error) {
        return { url, ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    })
  )
}

export async function readAgentChannelModelRows(
  channel: Pick<AgentChannel, 'baseUrl' | 'protocol' | 'authStyle'>,
  key: string,
  fetch: FetchLike,
  signal?: AbortSignal
): Promise<Map<string, Record<string, unknown>>> {
  const response = await fetch(
    agentChannelUpstreamUrl(
      channel.baseUrl,
      channel.protocol === 'gemini' ? '/v1beta/models' : '/v1/models'
    ),
    {
      method: 'GET',
      headers: {
        ...agentChannelAuthHeaders(channel, key),
        ...(channel.protocol === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {})
      },
      redirect: 'error',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
        : AbortSignal.timeout(15_000)
    }
  )
  if (!response.ok) {
    throw new Error(
      `HTTP ${response.status}: ${(await response.text().catch(() => '')).slice(0, 160)}`
    )
  }
  const body: unknown = await response.json()
  const data =
    channel.protocol === 'gemini' && isRecord(body) && Array.isArray(body.models)
      ? body.models
      : isRecord(body) && Array.isArray(body.data)
        ? body.data
        : []
  const rows = new Map<string, Record<string, unknown>>()
  for (const item of data) {
    if (channel.protocol === 'gemini' && isRecord(item) && typeof item.name === 'string') {
      rows.set(item.name.replace(/^models\//, ''), item)
    } else if (isRecord(item) && typeof item.id === 'string' && item.id.trim()) {
      rows.set(item.id, item)
    }
  }
  return new Map([...rows].sort(([a], [b]) => a.localeCompare(b)))
}

export async function listAgentChannelModels(
  ...args: Parameters<typeof readAgentChannelModelRows>
): Promise<string[]> {
  return [...(await readAgentChannelModelRows(...args)).keys()]
}

/** Lists models, or sends a 1-token request when the channel names a test model. */
export async function checkAgentChannelHealth(
  channel: AgentChannel,
  key: string,
  fetch: FetchLike,
  now: () => number
): Promise<AgentChannelHealth> {
  const checkedAt = now()
  const model =
    channel.protocol === 'gemini' && channel.testModel
      ? mapAgentChannelModel(channel.testModel, channel)
      : channel.testModel
  const anthropic = channel.protocol === 'anthropic'
  const gemini = channel.protocol === 'gemini'
  const path = gemini
    ? model
      ? `/v1beta/models/${encodeURIComponent(model)}:generateContent`
      : '/v1beta/models'
    : model
      ? anthropic
        ? '/v1/messages'
        : '/v1/responses'
      : '/v1/models'
  const body = model
    ? JSON.stringify(
        gemini
          ? {
              contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
              generationConfig: { maxOutputTokens: 1 }
            }
          : anthropic
            ? { model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }
            : { model, max_output_tokens: 16, input: 'ping' }
      )
    : undefined
  const timeout = AbortSignal.timeout(20_000)
  const started = now()
  try {
    const response = await fetch(agentChannelUpstreamUrl(channel.baseUrl, path), {
      method: model ? 'POST' : 'GET',
      headers: {
        ...agentChannelAuthHeaders(channel, key),
        'content-type': 'application/json',
        ...(anthropic ? { 'anthropic-version': '2023-06-01' } : {})
      },
      redirect: 'error',
      ...(body ? { body } : {}),
      signal: timeout
    })
    const latencyMs = now() - started
    const text = response.ok ? '' : (await response.text().catch(() => '')).slice(0, 200)
    return {
      ok: response.ok,
      status: response.status,
      latencyMs,
      ...(text ? { error: text } : {}),
      checkedAt
    }
  } catch (error) {
    return {
      ok: false,
      error: timeout.aborted ? 'Timed out' : error instanceof Error ? error.message : String(error),
      checkedAt
    }
  }
}
