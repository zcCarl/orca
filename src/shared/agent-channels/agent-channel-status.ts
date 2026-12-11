import type { AgentChannelProtocol } from './agent-channel-types'

export type AgentChannelStats = {
  requests: number
  successes: number
  failures: number
  failovers: number
  inputTokens: number
  outputTokens: number
  totalLatencyMs: number
  lastLatencyMs?: number
  lastUsedAt?: number
  lastError?: string
  lastErrorAt?: number
}

export type AgentChannelHealth = {
  ok: boolean
  status?: number
  latencyMs?: number
  error?: string
  checkedAt: number
}

/** What the provider reports as left on the account or key. */
export type AgentChannelBalance = {
  ok: boolean
  checkedAt: number
  remaining?: number
  total?: number
  used?: number
  /** ISO code such as CNY or USD. */
  currency?: string
  error?: string
}

export type AgentChannelRuntimeState = {
  hasKey: boolean
  cooldownUntil?: number
  stats: AgentChannelStats
  health?: AgentChannelHealth
  balance?: AgentChannelBalance
}

export type AgentChannelRelayStatus = {
  running: boolean
  port?: number
  error?: string
  /** Channel that served the latest successful request per protocol. */
  lastServed: Partial<Record<AgentChannelProtocol, string>>
  channels: Record<string, AgentChannelRuntimeState>
}

export function emptyAgentChannelStats(): AgentChannelStats {
  return {
    requests: 0,
    successes: 0,
    failures: 0,
    failovers: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalLatencyMs: 0
  }
}

export type AgentChannelEndpointProbe = {
  url: string
  ok: boolean
  status?: number
  latencyMs?: number
  error?: string
}

/** A channel being edited, for model listing before or after its key is saved. */
export type AgentChannelModelQuery = {
  protocol: 'anthropic' | 'openai'
  baseUrl: string
  authStyle?: 'x-api-key' | 'bearer' | 'both'
  /** A key typed into the form; otherwise the saved key of channelId. */
  key?: string
  channelId?: string
}
