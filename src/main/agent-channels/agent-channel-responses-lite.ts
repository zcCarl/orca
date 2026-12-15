import type { IncomingHttpHeaders } from 'node:http'
import { isRecord } from '../../shared/agent-channels/agent-channel-types'

const LITE_HEADER = 'x-openai-internal-codex-responses-lite'

/** Channel gateways can't call tools sent the responses-lite way, so send the standard Responses shape. */
export function standardResponsesRequest(
  body: Buffer,
  headers: IncomingHttpHeaders
): Buffer | null {
  if (!body.includes('"additional_tools"')) {
    return null
  }
  let request: unknown
  try {
    request = JSON.parse(body.toString('utf8'))
  } catch {
    return null
  }
  if (!isRecord(request) || !Array.isArray(request.input)) {
    return null
  }
  const lifted: unknown[] = []
  const input = request.input.filter((item: unknown) => {
    if (!isRecord(item) || item.type !== 'additional_tools' || !Array.isArray(item.tools)) {
      return true
    }
    lifted.push(...item.tools)
    return false
  })
  if (!lifted.length) {
    return null
  }
  const tools = [...(Array.isArray(request.tools) ? request.tools : []), ...lifted].flatMap(
    (tool: unknown) =>
      // Lite wraps plain tools in a `functions` namespace; gateways only call them at top level.
      isRecord(tool) &&
      tool.type === 'namespace' &&
      tool.name === 'functions' &&
      Array.isArray(tool.tools)
        ? tool.tools
        : [tool]
  )
  delete headers[LITE_HEADER]
  return Buffer.from(JSON.stringify({ ...request, input, tools }))
}
