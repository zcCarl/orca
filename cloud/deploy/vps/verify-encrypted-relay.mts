import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { relaySocket } from './verify-relay-edge.mjs'
import nacl from 'tweetnacl'
import { DeviceRegistry } from '../../../src/main/runtime/rpc/server/pairing/device-registry.ts'
import { MobileSocketWiring } from '../../../src/main/runtime/rpc/mobile/mobile-socket-wiring.ts'
import { CloudRelayTransport } from '../../../src/main/runtime/rpc/transports/relay-transport.ts'
import { SimulatedMobileE2EEV2Peer } from '../../../src/main/runtime/mobile-cloud-relay/testing/simulated-mobile-e2ee-v2-peer.ts'
import { hashRelayCredential } from '../../../src/shared/remote-runtime/relay/relay-credential-hash.ts'
import { relayDesktop } from './verify-relay-desktop.mts'
import { verifyRelayRenewal } from './verify-relay-renewal.mts'
import { startBrokerCheck } from './verify-relay-broker.mts'
import { id } from '../../apps/private-api/dist/core.js'

export async function verifyEncryptedRelay({
  dir,
  brokerOptions,
  key,
  control,
  relayHostId,
  endpoint,
  generation,
  next,
  send,
  cleanups,
  restart,
  initialGrant,
  assign,
  refresh
}) {
  const folder = join(dir, 'synthetic-desktop')
  mkdirSync(folder)
  const registry = new DeviceRegistry(folder),
    device = registry.addDevice('Isolated mobile', 'mobile')
  const relayDeviceId = device.deviceId
  const desktop = await relayDesktop(folder)
  const checkBroker = await startBrokerCheck({ ...brokerOptions, endpoint, cleanups, desktop })
  const wiring = new MobileSocketWiring({
    deviceRegistry: registry,
    e2eeKeypair: { ...key, publicKeyB64: Buffer.from(key.publicKey).toString('base64') },
    onText(socket, text, reply) {
      assert.equal(socket.transport.relayDeviceId, relayDeviceId)
      assert.equal(socket.device.deviceId, device.deviceId)
      desktop.dispatch(socket, JSON.parse(text), reply)
    },
    onBinary(socket, bytes) {
      assert.deepEqual([...bytes], [1, 2, 3])
    },
    onClose() {}
  })
  function attach() {
    const transport = new CloudRelayTransport({
      cellUrl: endpoint,
      relayHostId,
      generation,
      createSocket: (url, headers) => relaySocket(url, { headers, perMessageDeflate: false })
    })
    const detach = wiring.attachTransport(transport, (socket) => transport.metadataFor(socket))
    return { transport, detach }
  }
  let { transport, detach } = attach()
  const phones = []
  cleanups.push(async () => {
    for (const phone of phones) phone.terminate()
    await transport.stop()
    detach()
    wiring.dispose()
  })
  await transport.start()
  const mobileKey = nacl.box.keyPair()
  const read = async (ws) =>
    (await once(ws, 'message', { signal: AbortSignal.timeout(5000) }))[0].toString()
  async function connect(kind, credential) {
    const phone = relaySocket(endpoint.replace('http:', 'ws:') + '/v1/connect/' + relayHostId, {
      perMessageDeflate: false
    })
    phones.push(phone)
    await once(phone, 'open', { signal: AbortSignal.timeout(5000) })
    const opening = next(control, 'conn-open'),
      hello = next(phone, 'relay-hello')
    send(phone, 'relay-auth', { v: 1, mode: 'connect', credential })
    const connection = await opening
    assert.equal(connection.relayDeviceId, relayDeviceId)
    await transport.openConnection(connection)
    assert.equal((await hello).credentialKind, kind)
    const peer = new SimulatedMobileE2EEV2Peer(mobileKey, key.publicKey, relayHostId)
    const ready = read(phone)
    phone.send(JSON.stringify(peer.hello))
    assert(peer.acceptReady(JSON.parse(await ready)))
    const auth = read(phone)
    phone.send(
      peer.sealText(
        JSON.stringify({
          type: 'e2ee_auth',
          v: 2,
          transcriptHashB64: peer.transcriptHashB64,
          deviceToken: device.token
        })
      )
    )
    assert.equal(JSON.parse(peer.openText(await auth)).type, 'e2ee_authenticated')
    const check = () =>
      desktop.check(async (method, params) => {
        const response = read(phone),
          rid = id()
        phone.send(peer.sealText(JSON.stringify({ id: rid, method, params })))
        const encrypted = await response
        assert(!encrypted.includes('synthetic'))
        const decoded = JSON.parse(peer.openText(encrypted))
        assert.equal(decoded.id, rid)
        assert.equal(decoded._meta.runtimeId, desktop.runtimeId)
        assert.equal(decoded.ok, true, decoded.error?.message)
        return decoded.result
      })
    await check()
    return { phone, basisConnId: connection.connId, check }
  }
  send(control, 'invite-create', { reqId: id(), relayDeviceId })
  const invite = await next(control, 'invite-created')
  const first = await connect('invite', invite.inviteToken)
  const credential = randomBytes(32).toString('base64url')
  send(control, 'device-credential-install', {
    v: 1,
    reqId: id(),
    relayDeviceId,
    newResumeTokenHash: hashRelayCredential(credential),
    authorization: { mode: 'relay-basis', basisConnId: first.basisConnId }
  })
  assert.equal((await next(control, 'device-credential-installed')).currentVersion, 1)
  const longRun = process.env.PRIVATE_TEST_RELAY_EXPIRY === '1'
  if (!longRun) await checkBroker(false)
  await verifyRelayRenewal({ longRun, control, first, initialGrant, assign, refresh, send })
  if (longRun) await checkBroker(true)
  const closed = once(first.phone, 'close', { signal: AbortSignal.timeout(5000) })
  first.phone.close()
  await closed
  const second = await connect('resume', credential)
  send(control, 'device-resume-confirm', { v: 1, reqId: id(), basisConnId: second.basisConnId })
  assert.equal((await next(control, 'device-resume-confirmed')).acceptedAs, 'current')
  assert.equal(desktop.exchanges(), longRun ? 6 : 5)
  console.log(
    'OK: CloudRelayTransport / MobileSocketWiring / E2EE v2 / RpcDispatcher status.get + host.platform + files.read / durable credential / control refresh frame / disconnect and encrypted resume'
  )
  const disconnected = once(second.phone, 'close', { signal: AbortSignal.timeout(5000) })
  second.phone.close()
  await disconnected
  await transport.stop()
  detach()
  ;({ endpoint, control, generation } = await restart())
  ;({ transport, detach } = attach())
  await transport.start()
  const third = await connect('resume', credential)
  send(control, 'device-resume-confirm', { v: 1, reqId: id(), basisConnId: third.basisConnId })
  assert.equal((await next(control, 'device-resume-confirmed')).acceptedAs, 'current')
  assert.equal(desktop.exchanges(), longRun ? 7 : 6)
  console.log(
    'OK: reopened Relay database / rebuilt server and desktop transport / fresh proof / same paired device resumed encrypted exchange without invitation'
  )
  return third.phone
}
