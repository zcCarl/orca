import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { once } from 'node:events'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

async function checkQueuePermissions(app, home) {
  if (process.platform !== 'win32') return
  const security = app.loadWindowsSecurity()
  if ('error' in security) throw new Error(security.error)
  const queue = join(home, 'mobile-push-unregister-outbox.json')
  const protectedPath = (path) =>
    app.findSecureDaclViolation(
      security.addon.getDaclAces(path),
      security.userSid,
      path === home
    ) === null
  assert.ok(protectedPath(queue), 'Push queue must be protected when first published')
  const deadline = performance.now() + 5000
  while (!protectedPath(home)) {
    assert.ok(performance.now() < deadline, 'Push home DACL not protected after async propagation')
    await delay(20)
  }
  assert.ok(protectedPath(queue), 'Push queue must remain protected after propagation')
  console.log('OK: Windows Push home and unregister queue DACL verified')
}

export async function verifyPushLifetime(app, signed, home) {
  mkdirSync(home)
  const keypair = app.loadOrCreateE2EEKeypair(home)
  const hostFingerprint = app.deriveRelayHostId(keypair.publicKey)
  const original = globalThis.fetch
  const mode = process.env.ORCA_MOBILE_PUSH_MODE
  const device = {
    deviceId: 'mobile',
    scope: 'mobile',
    pushRegistration: { registrationId: 'second' }
  }
  const registry = {
    getDevice: (id) => (id === device.deviceId ? device : undefined),
    listDevices: () => [device],
    setPushRegistration(id, value) {
      assert.equal(id, device.deviceId)
      device.pushRegistration = value
      return true
    }
  }
  const requests = []
  const started = Promise.withResolvers()
  let registrar, queued, outbox, service
  let delayed = true
  let subscriptions = 0
  const retries = []
  function start(gatewayUrl = () => app.getOrcaPushGatewayUrl({}, true)) {
    outbox = new app.PushUnregisterOutbox(home)
    service = app.DesktopPushService.create({
      gatewayUrl,
      scheduleRetry: (run) => retries.push(run),
      runtime: {
        setMobilePushRegistrar: (value) => {
          registrar = value
        },
        onNotificationDispatched() {
          subscriptions++
          return () => subscriptions--
        }
      },
      runtimeRpc: {
        getE2EEKeypair: () => keypair,
        getDeviceRegistry: () => registry,
        getPushUnregisterOutbox: () => outbox,
        setOnPushUnregisterQueued: (value) => {
          queued = value
        }
      }
    })
    service.start()
  }
  process.env.ORCA_MOBILE_PUSH_MODE = 'disabled'
  globalThis.fetch = async (url, init) => {
    const { origin, pathname } = new URL(url)
    requests.push([origin, pathname, init.redirect])
    if (pathname === '/v1/host/challenge') {
      return Response.json(
        app.buildPushChallengeFixture({
          hostKeypair: keypair,
          gatewayOrigin: origin,
          hostFingerprint,
          issuedAt: Date.now()
        }).challenge
      )
    }
    if (pathname === '/v1/host/session') {
      return Response.json({
        sessionToken: 'synthetic',
        expiresAt: Date.now() + 600000,
        hostFingerprint
      })
    }
    if (init.method !== 'DELETE') throw new Error('unexpected push request')
    if (delayed) {
      started.resolve(init.signal)
      await once(init.signal, 'abort')
    }
    return new Response(null, { status: 204 })
  }
  try {
    new app.PushUnregisterOutbox(home).enqueue({ deviceId: 'old', registrationId: 'first' })
    await checkQueuePermissions(app, home)
    start()
    assert.equal(subscriptions, 0)
    assert.equal(requests.length, 0)
    service.stop()
    app.activateInstance(signed({ revision: 10, expiresAt: Date.now() + 60000 }))
    start(app.privateOrigins.auth)
    await service.flushUnregisterOutbox()
    assert.equal(requests.length, 0)
    assert.equal(retries.length, 1)
    service.stop()
    app.activateInstance(signed({ revision: 11, expiresAt: Date.now() + 1200 }))
    start()
    const wait = AbortSignal.timeout(5000)
    const timer = setTimeout(() => started.reject(new Error('delete not started')), 4000)
    const signal = await started.promise.finally(() => clearTimeout(timer))
    assert.equal(subscriptions, 1)
    await once(signal, 'abort', { signal: wait })
    await service.flushUnregisterOutbox()
    assert.equal(subscriptions, 0)
    assert.equal(queued, null)
    assert.equal(registrar, service)
    assert.deepEqual(await registrar.register({ deviceId: 'mobile' }), {
      registered: false,
      reason: 'gateway_unreachable'
    })
    assert.deepEqual(await registrar.unregister('mobile'), { unregistered: true })
    assert.equal(device.pushRegistration, null)
    retries[0]()
    assert.equal(requests.length, 3)
    assert.equal(retries.length, 1)
    service.stop()
    start()
    assert.deepEqual(
      outbox.pending().map((item) => item.registrationId),
      ['first', 'second']
    )
    assert.equal(requests.length, 3)
    service.stop()
    delayed = false
    app.activateInstance(signed({ revision: 12, expiresAt: Date.now() + 60000 }))
    start()
    await service.flushUnregisterOutbox()
    await checkQueuePermissions(app, home)
    assert.deepEqual(new app.PushUnregisterOutbox(home).pending(), [])
    const handshake = ['/v1/host/challenge', '/v1/host/session']
    const paths = [
      ...handshake,
      '/v1/devices/first',
      ...handshake,
      '/v1/devices/first',
      '/v1/devices/second'
    ]
    assert.deepEqual(
      requests,
      paths.map((path) => [app.privateOrigins.push, path, 'error'])
    )
    console.log(
      'OK: Push expiry / wrong origin refused / in-flight abort / offline opt-out / durable deletes after signed recovery'
    )
  } finally {
    service?.stop()
    globalThis.fetch = original
    if (mode === undefined) delete process.env.ORCA_MOBILE_PUSH_MODE
    else process.env.ORCA_MOBILE_PUSH_MODE = mode
  }
}
