import { appendFileSync } from 'node:fs'
import { isMainThread } from 'node:worker_threads'
import { channel } from 'node:diagnostics_channel'
import { networkObservations } from '../vps/verify-network-guard.mjs'
import { requestTarget } from '../vps/network-targets.mjs'

const log = process.env.PRIVATE_TEST_NETWORK
if (!log) {
  throw new Error('Missing temporary network audit')
}
const record = (label) => appendFileSync(log, `${label}\n`, { mode: 0o600 })
networkObservations.subscribe(record)
channel('undici:request:create').subscribe(({ request }) => {
  const kind = requestTarget(request?.origin, request?.path)
  if (kind === 'official' || kind === 'unknown') {
    return record(`http-${kind}`)
  }
  const host = new URL(request.origin).hostname
  record(host === '127.0.0.1' || host === '[::1]' ? 'http-local' : 'http-external')
})
if (isMainThread) {
  const send = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    if (
      String(url) === 'https://distribution.build.test/v1/releases/index.json' &&
      options?.credentials === 'omit' &&
      ['manual', 'error'].includes(options.redirect)
    ) {
      record('distribution-offline')
      throw new Error('Offline fixture')
    }
    if (
      url === process.env.PRIVATE_TEST_MANIFEST &&
      options?.redirect === 'error' &&
      options?.credentials === 'omit'
    ) {
      record('manifest-offline')
      throw new Error('Offline fixture')
    }
    return send(url, options)
  }
}
