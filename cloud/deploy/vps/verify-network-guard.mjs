import { guardResolversAndDatagrams } from './verify-network-dns-udp.mjs'
import { Socket, isIP } from 'node:net'
import { channel } from 'node:diagnostics_channel'
import assert from 'node:assert/strict'
import { officialHost, requestTarget } from './network-targets.mjs'

// Run only in a disposable test process. Count attempts even when the application handles an error.
if (process.env.ORCA_BACKGROUND_LAUNCH !== '1' || process.env.NODE_ENV === 'production') {
  throw new Error('Background test process required')
}
const attempts = { local: 0, official: 0, external: 0, unknown: 0 }
function classify(host) {
  if (typeof host !== 'string') {
    return 'unknown'
  }
  const name = host.toLowerCase()
  if (name === '127.0.0.1' || name === '::1' || name === '::ffff:127.0.0.1') {
    return 'local'
  }
  if (officialHost(name)) {
    return 'official'
  }
  return 'external'
}
function destination(args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (typeof options === 'object' && options !== null) {
    if ('path' in options && options.path && !('port' in options)) {
      return null
    }
    return 'host' in options ? options.host : undefined
  }
  if (typeof options === 'number' || (typeof options === 'string' && /^\d+$/.test(options))) {
    return args[1]
  }
  return typeof options === 'string' ? null : undefined
}
assert.equal(classify(destination([[{ host: 'relay.onorca.dev.', port: 443 }]])), 'official')
assert.equal(classify(destination([443, 'cloud.orca.dev'])), 'official')
assert.equal(classify(destination([{ host: '127.0.0.1.example.invalid', port: 443 }])), 'external')
assert.equal(classify(destination([{ port: 443 }])), 'unknown')
export const networkObservations = channel('orca.private-test.connection')
const dns = { ...attempts }
const udp = { ...attempts }
const restore = guardResolversAndDatagrams((protocol, host, allowNumeric) => {
  let kind = classify(host)
  if (kind === 'local' && (!allowNumeric || !isIP(host))) {
    kind = 'unknown'
  }
  const counts = protocol === 'dns' ? dns : udp
  counts[kind]++
  networkObservations.publish(`${protocol}-${kind}`)
  if (kind !== 'local') {
    throw new Error(`Non-loopback or unverified test ${protocol} attempt rejected`)
  }
})
const original = Socket.prototype.connect
let ipc = 0
let requests = 0
let officialRequests = 0
let unknownRequests = 0
const created = channel('undici:request:create')
function countFetch({ request }) {
  requests++
  const kind = requestTarget(request?.origin, request?.path)
  if (kind === 'official') {
    officialRequests++
  }
  if (kind === 'unknown') {
    unknownRequests++
  }
}
created.subscribe(countFetch)
Socket.prototype.connect = new Proxy(original, {
  apply(target, socket, args) {
    const host = destination(args)
    if (host === null) {
      ipc++
    } else {
      const kind = classify(host)
      attempts[kind]++
      networkObservations.publish(`tcp-${kind}`)
      if (kind !== 'local') {
        throw new Error('Non-loopback test connection rejected')
      }
    }
    return Reflect.apply(target, socket, args)
  }
})
export function finishNetworkAudit() {
  restore()
  Socket.prototype.connect = original
  created.unsubscribe(countFetch)
  return { ...attempts, dns, udp, ipc, requests, officialRequests, unknownRequests }
}

export function checkNetworkAudit(report) {
  for (const field of [
    ...Object.keys(attempts),
    'requests',
    'officialRequests',
    'unknownRequests'
  ]) {
    assert(Number.isSafeInteger(report[field]) && report[field] >= 0)
  }
  for (const protocol of ['dns', 'udp']) {
    const counts = report[protocol]
    for (const field of Object.keys(attempts)) {
      assert(Number.isSafeInteger(counts?.[field]) && counts[field] >= 0)
    }
    assert.equal(
      counts.official + counts.external + counts.unknown,
      0,
      `Unexpected ${protocol} attempt`
    )
  }
  assert(report.local > 0, 'No TCP observations')
  assert.equal(report.officialRequests + report.unknownRequests, 0, 'Unexpected HTTP target')
  assert.equal(report.official + report.external + report.unknown, 0, 'Unexpected network attempt')
}
