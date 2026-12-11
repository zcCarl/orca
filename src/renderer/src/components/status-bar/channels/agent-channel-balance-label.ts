import type { AgentChannelBalance } from '../../../../../shared/agent-channels/agent-channel-status'

const SYMBOLS: Readonly<Record<string, string>> = { CNY: '¥', USD: '$', EUR: '€' }

/** "¥12.30" style amount left on a channel, or null when the provider did not report one. */
export function agentChannelBalanceLabel(balance: AgentChannelBalance | undefined): string | null {
  if (!balance?.ok || balance.remaining === undefined) {
    return null
  }
  const amount = balance.remaining.toFixed(Math.abs(balance.remaining) >= 1000 ? 0 : 2)
  const symbol = balance.currency ? SYMBOLS[balance.currency] : undefined
  if (symbol) {
    return `${symbol}${amount}`
  }
  return balance.currency ? `${amount} ${balance.currency}` : amount
}
