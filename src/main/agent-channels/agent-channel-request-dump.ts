import { mkdir, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'

const SECRET_HEADERS = new Set(['authorization', 'x-api-key', 'cookie', 'proxy-authorization'])
let sequence = 0

/** Debug aid: with ORCA_AGENT_CHANNEL_DUMP_DIR set, saves each relayed request for offline replay. */
export function dumpRelayRequest(req: IncomingMessage, body: Buffer): void {
  const dir = process.env.ORCA_AGENT_CHANNEL_DUMP_DIR
  if (!dir) {
    return
  }
  const headers = Object.fromEntries(
    Object.entries(req.headers).map(([name, value]) => [
      name,
      SECRET_HEADERS.has(name) ? '<redacted>' : value
    ])
  )
  const file = join(dir, `${Date.now()}-${process.pid}-${++sequence}.json`)
  const record = JSON.stringify({
    method: req.method,
    url: req.url,
    headers,
    body: body.toString('utf8')
  })
  void mkdir(dir, { recursive: true })
    .then(() => writeFile(file, record, { mode: 0o600 }))
    .catch((error: unknown) => console.warn('[agent-channels] request dump failed', error))
}
