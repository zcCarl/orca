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

export type AgentChannelRuntimeState = {
  hasKey: boolean
  cooldownUntil?: number
  stats: AgentChannelStats
  health?: AgentChannelHealth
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
