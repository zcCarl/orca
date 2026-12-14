import type { NativeChatToolResultBlock } from '../native-chat-types'
import { isRecord } from '../../agent-channels/agent-channel-types'

export function agentShellOutput(
  output: string
): { text: string; failed: boolean; executed: number } | null {
  try {
    let value: unknown = JSON.parse(output)
    if (isRecord(value) && Array.isArray(value.content)) {
      const text = value.content.find((item) => isRecord(item) && item.type === 'text')
      if (isRecord(text) && typeof text.text === 'string') {
        value = JSON.parse(text.text)
      }
    }
    if (!isRecord(value) || typeof value.cwd !== 'string' || !Array.isArray(value.results)) {
      return null
    }
    const results = value.results
    if (
      !results.every(
        (r) => isRecord(r) && typeof r.output === 'string' && typeof r.index === 'number'
      )
    ) {
      return null
    }
    return {
      executed: results.every(
        (r, index) =>
          r.index === index && Number.isInteger(r.exitCode) && r.timedOut === false && !r.error
      )
        ? results.length
        : 0,
      failed: results.some((r) => r.exitCode !== 0 || r.timedOut || r.error),
      text: results
        .map((r) => {
          const state = r.timedOut ? 'Timed out' : r.error ? String(r.error) : `Exit ${r.exitCode}`
          const duration = typeof r.executionMs === 'number' ? ` · ${r.executionMs} ms` : ''
          const file =
            r.truncated && typeof r.outputFile === 'string'
              ? `\nTruncated · Full output: ${r.outputFile}`
              : ''
          return `#${r.index + 1} · ${state}${duration}\n${r.output}${file}`
        })
        .join('\n\n')
    }
  } catch {
    return null
  }
}

const executed = new WeakMap<NativeChatToolResultBlock, number>()
export const shellExecutionCount = (body: NativeChatToolResultBlock): number =>
  executed.get(agentShellResult(body)) ?? 0
const shellResults = new WeakSet<NativeChatToolResultBlock>()
export const hasAgentShellOutput = (body: NativeChatToolResultBlock): boolean =>
  shellResults.has(body)
const normalized = new WeakMap<NativeChatToolResultBlock, NativeChatToolResultBlock>()
export function agentShellResult(body: NativeChatToolResultBlock): NativeChatToolResultBlock {
  const cached = normalized.get(body)
  if (cached) {
    return cached
  }
  const parsed = agentShellOutput(body.output)
  const result: NativeChatToolResultBlock = parsed
    ? {
        ...body,
        output: parsed.text,
        isError: body.isError || parsed.failed
      }
    : body
  if (parsed) {
    shellResults.add(result)
    if (parsed.executed) {
      executed.set(result, parsed.executed)
    }
  }
  normalized.set(body, result)
  normalized.set(result, result)
  return result
}
