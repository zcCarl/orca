import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createSocket } from 'node:dgram'
import { lookup } from 'node:dns'
import { lookup as lookupAsync, Resolver } from 'node:dns/promises'
import { promisify } from 'node:util'
import { channel } from 'node:diagnostics_channel'
import { requestTarget } from './network-targets.mjs'
import { finishNetworkAudit, checkNetworkAudit } from './verify-network-guard.mjs'

const official = [
  'https://relay.onorca.dev./connect',
  'https://orca.dev:444/',
  'https://api.github.com/repos/StablyAI/Orca/releases/latest',
  'https://github.com/stablyai/orca-hourly/releases/download/tag/file',
  'https://github.com/stablyai/orca-multipass-recipes.git/info/refs',
  'https://github.com/stablyai%2Forca-plugins.git',
  'https://github.com/apps/orca-ide/installations/new',
  'https://raw.githubusercontent.com/stablyai/orca-community-plugins/main/catalog.json',
  'https://codeload.github.com/stablyai/orca/zip/main',
  'https://fcm.googleapis.com/v1/projects/onorca-cloud/messages:send'
]
const unrelated = [
  'https://orca.dev.example.test/',
  'https://notorca.dev/',
  'https://github.com/acme/orca/releases/latest',
  'https://api.github.com/repos/stablyai/orca-personal/releases',
  'https://api.github.com/users/stablyai/orca',
  'https://github.com/acme/demo?redirect=https://orca.dev',
  'https://github.com.invalid/stablyai/orca',
  'https://fcm.googleapis.com/v1/projects/acme/messages:send'
]
const created = channel('undici:request:create')
for (const entry of [...official, ...unrelated]) {
  const url = new URL(entry)
  const path = url.pathname + url.search
  assert.equal(requestTarget(url.origin, path), official.includes(entry) ? 'official' : 'other')
  created.publish({ request: { origin: url.origin, path } })
}
created.publish({ request: {} })
const host = '127.0.0.1'
assert.equal((await promisify(lookup)(host)).address, host)
assert.equal((await lookupAsync(host)).address, host)
assert.throws(() => new Resolver().reverse(undefined), /dns attempt rejected/)
const udp = createSocket('udp4')
try {
  udp.bind(0, host)
  await once(udp, 'listening')
  const port = udp.address().port
  const receive = async (send) => {
    const delivered = once(udp, 'message', { signal: AbortSignal.timeout(5000) })
    send()
    const [bytes] = await delivered
    assert.equal(bytes.toString(), 'local')
  }
  await receive(() => udp.send('local', port, host))
  await receive(() => udp.send(Buffer.from('local'), 0, 5, port, host))
  assert.throws(() => udp.send('local', 0, '192.0.2.1'), /udp attempt rejected/)
  udp.connect(port, host)
  await once(udp, 'connect')
  await receive(() => udp.send('local'))
} finally {
  udp.close()
}
const audit = finishNetworkAudit()
assert(audit.dns.local >= 2)
assert.equal(audit.dns.unknown, 1)
assert(audit.udp.local >= 4)
assert.equal(audit.udp.external, 1)
const validHttp = { ...audit, local: 1, officialRequests: 0, unknownRequests: 0 }
assert.throws(() => checkNetworkAudit(validHttp), /Unexpected dns attempt/)
assert.throws(
  () => checkNetworkAudit({ ...validHttp, dns: { ...audit.dns, unknown: 0 } }),
  /Unexpected udp attempt/
)
assert.throws(() => checkNetworkAudit({ ...validHttp, dns: undefined }))
console.log('OK: explicit DNS, UDP variants, real loopback and rejected attempts')
const validTransport = {
  ...audit,
  local: 1,
  dns: { ...audit.dns, unknown: 0 },
  udp: { ...audit.udp, external: 0 }
}
assert.equal(audit.officialRequests, official.length)
assert.equal(audit.unknownRequests, 1)
assert.equal(audit.requests, official.length + unrelated.length + 1)
assert.throws(() => checkNetworkAudit({ ...validTransport, unknownRequests: 0 }), /HTTP target/)
assert.throws(() => checkNetworkAudit({ ...validTransport, officialRequests: 0 }), /HTTP target/)
console.log('OK: HTTP target attribution, unrelated repositories, unknown and blocked attempts')
