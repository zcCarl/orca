import {
  agentChannelUpstreamUrl,
  type AgentChannel
} from '../../shared/agent-channels/agent-channel-types'
import type { AgentChannelHealth } from '../../shared/agent-channels/agent-channel-status'
import { agentChannelAuthHeaders } from './agent-channel-http'

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** Lists models, or sends a 1-token request when the channel names a test model. */
export async function checkAgentChannelHealth(
  channel: AgentChannel,
  key: string,
  fetch: FetchLike,
  now: () => number
): Promise<AgentChannelHealth> {
  const checkedAt = now()
  const model = channel.testModel
  const anthropic = channel.protocol === 'anthropic'
  const path = model ? (anthropic ? '/v1/messages' : '/v1/chat/completions') : '/v1/models'
  const body = model
    ? JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] })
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
