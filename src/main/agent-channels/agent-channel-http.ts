import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  AgentChannelUsageTap,
  type AgentChannelTokenUsage
} from '../../shared/agent-channels/agent-channel-usage'
import { timingSafeEqual } from 'node:crypto'
import {
  defaultAgentChannelAuthStyle,
  isRecord,
  mapAgentChannelModel,
  type AgentChannel,
  type AgentChannelProtocol
} from '../../shared/agent-channels/agent-channel-types'

const MAX_BODY_BYTES = 64 * 1024 * 1024

// Client hop-by-hop and auth headers; upstream auth is replaced with the channel's key.
export const REQUEST_HEADERS_NOT_FORWARDED = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'host',
  'content-length',
  'authorization',
  'x-api-key',
  'x-goog-api-key',
  'accept-encoding',
  // Fetch-spec forbidden names; Chromium's net.fetch fails with ERR_INVALID_ARGUMENT on them.
  'accept-charset',
  'access-control-request-headers',
  'access-control-request-method',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'origin',
  'referer',
  'via'
])
const FORBIDDEN_REQUEST_HEADER_PREFIXES = ['sec-', 'proxy-']

// Fetch decodes compressed bodies, so these response headers would mislabel what we forward.
const RESPONSE_HEADERS_NOT_FORWARDED = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-encoding',
  'content-length'
])

export type BufferedUpstreamResponse = { status: number; headers: Headers; body: Buffer }

export class UpstreamFailure extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly response?: BufferedUpstreamResponse,
    readonly ambiguous = false
  ) {
    super(message)
  }
}

export function shouldFailover(status: number): boolean {
  return status === 401 || status === 403 || status === 408 || status === 429 || status >= 500
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Accepts the relay token as either an x-api-key or a Bearer credential. */
export function presentsRelayToken(req: IncomingMessage, token: string): boolean {
  const presented: string[] = []
  const apiKey = req.headers['x-api-key']
  if (typeof apiKey === 'string') {
    presented.push(apiKey.trim())
  }
  const google = req.headers['x-goog-api-key']
  if (typeof google === 'string') {
    presented.push(google.trim())
  }
  const auth = req.headers.authorization
  if (typeof auth === 'string' && /^bearer\s+/i.test(auth)) {
    presented.push(auth.replace(/^bearer\s+/i, '').trim())
  }
  return presented.some((value) => safeEqual(value, token))
}

export function relayErrorBody(
  protocol: AgentChannelProtocol | null,
  message: string,
  code = 500
): string {
  if (protocol === 'gemini') {
    return JSON.stringify({ error: { code, message } })
  }
  return JSON.stringify(
    protocol === 'anthropic'
      ? { type: 'error', error: { type: 'api_error', message } }
      : { error: { message, type: 'orca_channel_relay_error' } }
  )
}

export function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export function forwardedRequestHeaders(req: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (
      typeof value === 'string' &&
      !REQUEST_HEADERS_NOT_FORWARDED.has(name) &&
      !FORBIDDEN_REQUEST_HEADER_PREFIXES.some((prefix) => name.startsWith(prefix))
    ) {
      headers[name] = value
    }
  }
  return headers
}

export function forwardedResponseHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, name) => {
    if (!RESPONSE_HEADERS_NOT_FORWARDED.has(name)) {
      result[name] = value
    }
  })
  return result
}

export function rewriteRequestModel(
  body: Buffer,
  channel: AgentChannel,
  contentType: string
): Buffer {
  if ((!channel.modelMap && !channel.models) || !body.length || !contentType.includes('json')) {
    return body
  }
  try {
    const parsed: unknown = JSON.parse(body.toString('utf8'))
    if (!isRecord(parsed) || typeof parsed.model !== 'string') {
      return body
    }
    const mapped = mapAgentChannelModel(parsed.model, channel)
    return mapped === parsed.model
      ? body
      : Buffer.from(JSON.stringify({ ...parsed, model: mapped }))
  } catch {
    return body
  }
}

export async function failoverFailure(response: Response): Promise<UpstreamFailure> {
  const body = Buffer.from(await response.arrayBuffer().catch(() => new ArrayBuffer(0)))
  return new UpstreamFailure(
    body.toString('utf8').slice(0, 300) || response.statusText,
    response.status,
    { status: response.status, headers: response.headers, body }
  )
}

/** Streams the upstream response to the agent while counting token usage. */
export async function pipeUpstreamResponse(
  response: Response,
  res: ServerResponse
): Promise<{ error: string | null; usage: AgentChannelTokenUsage; responseId?: string }> {
  res.writeHead(response.status, forwardedResponseHeaders(response.headers))
  const tap = new AgentChannelUsageTap(
    (response.headers.get('content-type') ?? '').includes('event-stream')
  )
  const decoder = new TextDecoder()
  let error: string | null = response.ok ? null : `HTTP ${response.status}`
  try {
    if (response.body) {
      for await (const chunk of response.body) {
        tap.push(decoder.decode(chunk, { stream: true }))
        if (!res.write(chunk)) {
          await new Promise<void>((resolve) => res.once('drain', resolve))
        }
      }
    }
    res.end()
  } catch (caught) {
    // Bytes already reached the agent, so a mid-stream failure cannot fail over.
    error = caught instanceof Error ? caught.message : String(caught)
    res.destroy()
  }
  const usage = tap.finish()
  if (!error && tap.responseFailed) {
    error = 'Channel returned a failed response'
  }
  return { error, usage, responseId: tap.responseId }
}

export function agentChannelAuthHeaders(
  channel: Pick<AgentChannel, 'authStyle' | 'protocol' | 'baseUrl'>,
  key: string
): Record<string, string> {
  if (channel.protocol === 'gemini') {
    const headers: Record<string, string> = { 'x-goog-api-key': key }
    if (new URL(channel.baseUrl).hostname !== 'generativelanguage.googleapis.com') {
      headers.authorization = `Bearer ${key}`
    }
    return headers
  }
  const style = channel.authStyle ?? defaultAgentChannelAuthStyle(channel.protocol)
  return {
    ...(style !== 'bearer' ? { 'x-api-key': key } : {}),
    ...(style !== 'x-api-key' ? { authorization: `Bearer ${key}` } : {})
  }
}
