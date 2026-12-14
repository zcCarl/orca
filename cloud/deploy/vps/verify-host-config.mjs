import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname } from 'node:path'

assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
assert.equal(dirname(process.argv[2]), process.cwd())
assert(basename(process.cwd()).startsWith('private-instance-'))
const expected = JSON.parse(readFileSync(0, 'utf8'))
const calls = []
globalThis.fetch = async (url, options) => {
  calls.push({ url, redirect: options?.redirect, credentials: options?.credentials })
  if (!expected.response) throw new Error('offline')
  return Response.json(expected.response)
}
const host = createRequire(import.meta.url)(process.argv[2])
const home = host.resolveUserDataPath()
assert.notEqual(home, process.env.ORCA_USER_DATA_PATH)
process.env.ORCA_USER_DATA_PATH = home
await host.startPrivateInstance(home)
function verifyActiveConfiguration() {
  assert.equal(host.privateCloud.revision, expected.revision)
  assert.equal(host.privateInstanceExpired(), expected.disabled)
  const auth = host.getOrcaCloudAuthConfig(process.env, true, true)
  assert.equal(auth.configured, !expected.disabled)
  if (!expected.disabled) {
    assert.equal(auth.config.apiBaseUrl, expected.issuer)
    assert.equal(auth.config.relayDirectorUrl, expected.expectedOrigins.relay)
    assert.equal(host.resolveConnectorOrigin(process.env, true), expected.expectedOrigins.connector)
    assert.equal(host.getOrcaPushGatewayUrl(process.env, true), expected.expectedOrigins.push)
  }
}
verifyActiveConfiguration()
const relay = expected.expectedOrigins.relay
const requests = []
const regionCatalog = { v: 1, regions: [{ region: 'us-central1', probeOrigins: [relay] }] }
const send = async (url, options) => {
  requests.push(url)
  assert.equal(options.redirect, 'error')
  return Response.json(regionCatalog)
}
const catalog = (origin) => host.fetchRelayRegionCatalog(origin, send, 1000)
for (const wrong of [
  process.env.ORCA_RELAY_URL,
  expected.issuer,
  relay.replace('://', '://other.')
]) {
  await assert.rejects(catalog(wrong), /invalid relay director origin/)
  assert.equal(await host.probeRelayOrigin(wrong, send), null)
}
assert.deepEqual(requests, [])
if (expected.disabled) {
  await assert.rejects(catalog(relay), /invalid relay director origin/)
  assert.equal(await host.probeRelayOrigin(relay, send), null)
  await assert.rejects(
    host.exchangeRelayAuthorization({
      endpoint: `${expected.issuer}/v1/desktop/auth/relay-token`,
      fetch: send
    }),
    /expired_instance_update/
  )
  await assert.rejects(host.requestRelayAssignment({ directorUrl: relay, fetch: send }))
  assert.throws(() => host.resolveConnectorOrigin(process.env, true), /expired_instance_update/)
  assert.throws(() => host.getOrcaPushGatewayUrl(process.env, true), /expired_instance_update/)
  assert.deepEqual(requests, [])
} else {
  assert.deepEqual(await catalog(relay), regionCatalog)
  assert.deepEqual(requests, [`${relay}/v1/regions`])
}
process.once('beforeExit', () => {
  verifyActiveConfiguration()
  assert.deepEqual(calls, [
    {
      url: expected.issuer + '/.well-known/orca-instance.json',
      redirect: 'error',
      credentials: 'omit'
    }
  ])
})
