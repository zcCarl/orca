import { isRecord } from './agent-channel-types'

export type AgentChannelTokenUsage = { inputTokens: number; outputTokens: number }

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** Reads Gemini, Anthropic (messages) and OpenAI (chat/responses) usage objects. */
function usageFrom(u: unknown): AgentChannelTokenUsage | null {
  if (!isRecord(u)) {
    return null
  }
  const input =
    num(u.promptTokenCount) +
    num(u.input_tokens) +
    num(u.prompt_tokens) +
    num(u.cache_read_input_tokens) +
    num(u.cache_creation_input_tokens)
  const output =
    num(u.candidatesTokenCount) +
    num(u.thoughtsTokenCount) +
    num(u.output_tokens) +
    num(u.completion_tokens)
  return input || output ? { inputTokens: input, outputTokens: output } : null
}

function usageInEvent(e: unknown): AgentChannelTokenUsage | null {
  if (!isRecord(e)) {
    return null
  }
  const nested = (key: string): unknown => {
    const inner = e[key]
    return isRecord(inner) ? inner.usage : undefined
  }
  return (
    usageFrom(e.usageMetadata) ??
    usageFrom(e.usage) ??
    usageFrom(nested('message')) ??
    usageFrom(nested('response'))
  )
}

/** Accumulates usage from a streamed (SSE) or buffered JSON response; streams report running totals. */
export class AgentChannelUsageTap {
  private id?: string
  private failed = false
  get responseFailed(): boolean {
    return this.failed
  }
  get responseId(): string | undefined {
    return this.id
  }

  private observe(event: unknown): void {
    if (!isRecord(event)) {
      return
    }
    const payload = isRecord(event.response)
      ? event.response
      : isRecord(event.message)
        ? event.message
        : event
    this.failed ||=
      event.type === 'error' ||
      event.type === 'response.failed' ||
      payload.status === 'failed' ||
      !!payload.error
    const id = payload.id
    if (
      typeof id === 'string' &&
      id.length > 0 &&
      id.length <= 512 &&
      (payload !== event || event.usage || event.object === 'chat.completion.chunk')
    ) {
      this.id = id
    }
    this.merge(usageInEvent(event))
  }

  private pending = ''
  private body = ''
  private bodyOverflow = false
  private usage: AgentChannelTokenUsage = { inputTokens: 0, outputTokens: 0 }

  constructor(
    private readonly streaming: boolean,
    private readonly maxBufferedBody = 8 * 1024 * 1024
  ) {}

  push(chunk: string): void {
    if (!this.streaming) {
      if (this.body.length + chunk.length > this.maxBufferedBody) {
        this.bodyOverflow = true
        this.body = ''
      } else if (!this.bodyOverflow) {
        this.body += chunk
      }
      return
    }
    this.pending += chunk
    const lines = this.pending.split(/\r?\n/)
    this.pending = lines.pop() ?? ''
    lines.forEach((line) => this.readLine(line))
  }

  private readLine(line: string): void {
    if (!line.startsWith('data:')) {
      return
    }
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') {
      return
    }
    try {
      this.observe(JSON.parse(data))
    } catch {
      // Non-JSON data lines carry no usage.
    }
  }

  private merge(next: AgentChannelTokenUsage | null): void {
    if (!next) {
      return
    }
    this.usage = {
      inputTokens: Math.max(this.usage.inputTokens, next.inputTokens),
      outputTokens: Math.max(this.usage.outputTokens, next.outputTokens)
    }
  }

  finish(): AgentChannelTokenUsage {
    if (this.streaming) {
      if (this.pending) {
        this.readLine(this.pending)
        this.pending = ''
      }
    } else if (!this.bodyOverflow && this.body) {
      try {
        this.observe(JSON.parse(this.body))
      } catch {
        // Non-JSON bodies carry no usage.
      }
    }
    return this.usage
  }
}
