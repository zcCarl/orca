import type { AgentChannel } from '../../../../../../shared/agent-channels/agent-channel-types'

export function formatModelMap(map: AgentChannel['modelMap']): string {
  return Object.entries(map ?? {})
    .map(([from, to]) => `${from}=${to}`)
    .join('\n')
}

/** `from=to` per line; lines without both sides are ignored. */
export function parseModelMap(text: string): Record<string, string> | undefined {
  const entries = text.split(/\r?\n/).flatMap((line) => {
    const at = line.indexOf('=')
    const from = at > 0 ? line.slice(0, at).trim() : ''
    const to = at > 0 ? line.slice(at + 1).trim() : ''
    return from && to ? [[from, to] as const] : []
  })
  return entries.length ? Object.fromEntries(entries) : undefined
}
