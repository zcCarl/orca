import type { AgentChannel, AgentChannelRelaySettings } from './agent-channel-types'
import type { AgentChannelRelayStatus } from './agent-channel-status'

export function channelKeyId(row: AgentChannel): string {
  const p = row.provider
  if (!p) {
    return row.id
  }
  return `provider:${JSON.stringify([
    p.id,
    p.override ? row.id : null,
    p.override ?? p.revision,
    new URL(row.baseUrl).origin
  ])}`
}
export function providerUsage(rows: AgentChannel[], status: AgentChannelRelayStatus | null) {
  const balances = new Map<string, number>()
  const seen = new Set<string>()
  let tokens = 0,
    unknown = false
  for (const row of rows) {
    const state = status?.channels[row.id]
    if (state) {
      tokens += state.stats.inputTokens + state.stats.outputTokens
    }
    const key = channelKeyId(row)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const b = state?.balance
    if (!b?.ok || b.remaining === undefined || !b.currency) {
      unknown = true
      continue
    }
    balances.set(b.currency, (balances.get(b.currency) ?? 0) + b.remaining)
  }
  return { tokens, balances, unknown }
}
export function preferProvider(relay: AgentChannelRelaySettings, rows: AgentChannel[]) {
  const pinned = { ...relay.pinned }
  const official = new Set(relay.official)
  for (const row of rows) {
    if (row.enabled) {
      pinned[row.protocol] = row.id
      official.delete(row.protocol)
    }
  }
  return { ...relay, enabled: true, pinned, official: [...official] }
}
