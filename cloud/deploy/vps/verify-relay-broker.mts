import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, mkdir } from 'node:fs/promises'
import { EventEmitter, once } from 'node:events'
import assert from 'node:assert/strict'
import { loginFetch, relayFetch, relaySocket } from './verify-relay-edge.mjs'
import nacl from 'tweetnacl'
import { compileInstance } from './client.mjs'
import { signUpdate } from './sign-instance.mjs'
import { prepareBrokerAccount } from './verify-relay-account.mts'
import { MobileSocketWiring } from '../../../src/main/runtime/rpc/mobile/mobile-socket-wiring.ts'
import { DeviceRegistry } from '../../../src/main/runtime/rpc/server/pairing/device-registry.ts'
import { SimulatedMobileE2EEV2Peer } from '../../../src/main/runtime/mobile-cloud-relay/testing/simulated-mobile-e2ee-v2-peer.ts'

export async function brokerBuild(root, reports = false) {
  let pub = join(root, 'public')
  const pin = createHash('sha256')
    .update((await readFile(join(pub, 'config.pub'), 'utf8')).trim())
    .digest('hex')
  if (reports) {
    const target = join(root, 'test-reports-public')
    signUpdate(
      pub,
      join(root, 'offline/config.key'),
      pin,
      'test.orca.synthetic',
      {
        revision: 2,
        expiresAt: Date.now() + 3600000,
        projectReports: { 'build-reports': 'https://reports.p0.test' }
      },
      target
    )
    pub = target
  }
  const instance = compileInstance(pub, pin, 'test.orca.synthetic')
  const outfile = join(root, reports ? 'project-client.cjs' : 'broker.cjs')
  await build({
    platform: 'node',
    format: 'cjs',
    bundle: true,
    outfile,
    stdin: {
      resolveDir: fileURLToPath(new URL('../../../', import.meta.url)),
      contents: `
      export { RelaySessionBroker } from './src/main/runtime/mobile-cloud-relay/session-lifecycle/relay-session-broker'
      export { activateInstance, privateInstanceExpired } from './src/shared/private-cloud/instance'
      export { RelayAuthCoordinator } from './src/main/runtime/mobile-cloud-relay/authentication/relay-auth-coordinator'
      export { readRelayAuthContext } from './src/main/runtime/mobile-cloud-relay/authentication/relay-auth-context'
      export { readPrivateProjectReport } from './src/main/orca-profiles/cloud-auth/private-project-report'
      ${
        reports
          ? `
      export { RpcDispatcher } from './src/main/runtime/rpc/dispatcher'
      export { pinnedInstance, privateFolder } from './src/shared/private-cloud/instance'
      export { PROJECT_RUNTIME_METHODS } from './src/main/runtime/rpc/methods/projects/project-runtime-rpc-methods'
      export { setAppEnvironment, hasAppEnvironment, getAppEnvironment } from './src/shared/app-lifecycle/app-environment'
      export { initDataPath } from './src/main/persistence/loading-store/user-data-path'
      `
          : ''
      }
      export { createOrcaCloudProfile, revokeOrcaCloudSession } from './src/main/orca-profiles/cloud-auth/profile-cloud-client'
      export { createCloudLinkedOrcaProfileRecord } from './src/main/orca-profiles/cloud-auth/profile-cloud-index'
      export { getOrcaCloudAuthConfig } from './src/main/orca-profiles/cloud-auth/profile-cloud-auth-config'
      export { readFreshOrcaCloudSession } from './src/main/orca-profiles/cloud-session/profile-cloud-session-refresh'
      export { signInCloudSession, signOutCloudSession, readCloudSession } from './src/main/orca-profiles/cloud-session/profile-cloud-session-owner'
      export { getOrcaCloudSessionPath } from './src/main/orca-profiles/cloud-session/profile-cloud-session-store'
      export { ensureActiveOrcaProfile, setActiveOrcaProfile } from './src/main/orca-profiles/profile-index-store'
      export { getMainHttpClient, setMainHttpClient } from './src/main/network/http-client'
      export { getSecretStore, setSecretStore, hasSecretStore, _resetSecretStoreForTests } from './src/shared/secure-storage/secret-store'
    `
    },
    plugins: [
      {
        name: 'private-broker',
        setup(b) {
          // The native loader derives its trusted package root from its own location.
          if (process.platform === 'win32') {
            b.onResolve({ filter: /\/windows-security-addon$/ }, () => ({
              path: fileURLToPath(
                new URL(
                  '../../../src/shared/secure-storage/windows-security-addon.ts',
                  import.meta.url
                )
              ),
              external: true
            }))
          }
          b.onResolve({ filter: /^[a-z@]/ }, ({ path, resolveDir }) => {
            if (path.startsWith('node:')) return
            return {
              path: createRequire(join(resolveDir, 'index.cjs')).resolve(path),
              external: true
            }
          })
          b.onLoad({ filter: /private-cloud[\\/]deployment\.json$/ }, () => ({
            loader: 'json',
            contents: JSON.stringify(instance)
          }))
        }
      }
    ]
  })
  const api = createRequire(import.meta.url)(outfile)
  return {
    ...api,
    origins: instance.origins,
    expireSoon() {
      const update = signUpdate(
        pub,
        join(root, 'offline/config.key'),
        pin,
        'test.orca.synthetic',
        {
          revision: instance.revision + 1,
          expiresAt: Date.now() + 2500
        },
        join(root, reports ? 'test-project-expiry' : 'test-relay-expiry')
      )
      api.activateInstance(update.bundle)
    }
  }
}

async function createHost(folder, desktop) {
  const key = nacl.box.keyPair()
  const keypair = { ...key, publicKeyB64: Buffer.from(key.publicKey).toString('base64') }
  await mkdir(folder)
  const deviceRegistry = new DeviceRegistry(folder)
  const device = deviceRegistry.addDevice('Synthetic broker phone', 'mobile')
  const wiring = new MobileSocketWiring({
    deviceRegistry,
    e2eeKeypair: keypair,
    onText(socket, text, reply) {
      assert.equal(socket.device.deviceId, device.deviceId)
      assert.equal(socket.transport.relayDeviceId, device.deviceId)
      desktop.dispatch(socket, JSON.parse(text), reply)
    },
    onBinary() {
      assert.fail('Unexpected broker binary frame')
    },
    onClose() {}
  })
  return { key, keypair, device, wiring }
}

export async function startBrokerCheck({ root, base, endpoint, account, cleanups, desktop }) {
  const client = await brokerBuild(root)
  const { RelaySessionBroker, getOrcaCloudAuthConfig, origins } = client
  const config = getOrcaCloudAuthConfig({}, true)
  assert.equal(config.configured, true)
  const authConfig = config.config
  assert.equal(authConfig.relayDirectorUrl, origins.relay)
  assert.equal(authConfig.relayTokenEndpoint, origins.auth + '/v1/desktop/auth/relay-token')
  const profiles = prepareBrokerAccount(client, authConfig, { root, base, account, cleanups })
  const hosts = []
  const grants = []
  const controls = []
  const data = []
  let current = account,
    refreshes = 0,
    active = true
  const stop = () => {
    if (!active) return
    active = false
    coordinator.stop()
    for (const host of hosts) {
      host.phone?.terminate()
      host.wiring.dispose()
    }
    for (const ws of [...controls, ...data]) ws.terminate()
    profiles.restore()
  }
  cleanups.push(stop)
  const relayWs = (url) => {
    const target = new URL(url)
    assert.equal(target.origin, origins.relay.replace('https:', 'wss:'))
    return endpoint.replace('http:', 'ws:') + target.pathname + target.search
  }
  const events = new EventEmitter()
  const coordinator = new client.RelayAuthCoordinator({
    readContext: profiles.readContext,
    onStatus(status) {
      if (status === 'registered' || status === 'offline') events.emit('settled', status)
    },
    async openBroker({ context, isCurrent, refreshAccessToken }) {
      assert.equal(context.identity.userId, current.cloud.userId)
      assert.equal(context.identity.profileId, current.cloud.cloudProfileId)
      assert.equal(context.identity.organizationId, current.cloud.activeOrgId ?? '')
      assert(context.accessToken === current.accessToken)
      const host = await createHost(join(root, 'broker-device-' + hosts.length), desktop)
      hosts.push(host)
      return RelaySessionBroker.connect({
        authConfig,
        accessToken: context.accessToken,
        keypair: host.keypair,
        appVersion: '1.4.214',
        identity: context.identity,
        mobileSocketWiring: host.wiring,
        isCurrent,
        onStatus: () => {},
        refreshAccessToken: async (origin) => {
          assert(!origin || origin === origins.auth)
          refreshes++
          return refreshAccessToken(origin)
        },
        fetch: async (input, init) => {
          const url = new URL(input)
          const mint = url.href === authConfig.relayTokenEndpoint
          if (mint)
            assert(
              new Headers(init.headers).get('authorization') === 'Bearer ' + current.accessToken
            )
          if (!mint) assert.equal(url.href, origins.relay + '/v1/assign')
          const res = await (mint ? loginFetch : relayFetch)(
            (mint ? base : endpoint) + url.pathname,
            {
              ...init,
              redirect: 'error'
            }
          )
          if (mint && res.ok) {
            const { expiresAt } = await res.clone().json()
            grants.push({ at: Date.now(), expiresAt })
          }
          return res
        },
        createControlSocket(url, jwt) {
          const socket = relaySocket(relayWs(url), {
            headers: { Authorization: `Bearer ${jwt}` },
            perMessageDeflate: false
          })
          controls.push(socket)
          return socket
        },
        createDataSocket(url, headers) {
          const socket = relaySocket(relayWs(url), { headers, perMessageDeflate: false })
          data.push(socket)
          return socket
        }
      })
    }
  })
  const reconcile = async (expected = 'registered') => {
    const settled = once(events, 'settled', { signal: AbortSignal.timeout(15000) })
    coordinator.reconcile()
    assert.equal((await settled)[0], expected)
    return coordinator.getLiveBroker()
  }
  const broker = await reconcile()
  assert(broker.isLive())
  assert.equal(grants.length, 1)
  console.log('OK: private desktop RelaySessionBroker registered a second independent host')
  const pair = async (broker, host) => {
    const { device, key } = host
    const invitation = await broker.createPairingRelay(device.deviceId)
    const hostId = broker.hostId
    const phone = relaySocket(endpoint.replace('http:', 'ws:') + '/v1/connect/' + hostId, {
      perMessageDeflate: false
    })
    host.phone = phone
    await once(phone, 'open', { signal: AbortSignal.timeout(5000) })
    const roundTrip = async (message) => {
      const response = once(phone, 'message', { signal: AbortSignal.timeout(8000) })
      phone.send(typeof message === 'string' ? message : JSON.stringify(message))
      return (await response)[0].toString()
    }
    const hello = await roundTrip({
      type: 'relay-auth',
      v: 1,
      mode: 'connect',
      credential: invitation.inviteToken
    })
    assert.equal(JSON.parse(hello).type, 'relay-hello')
    const peer = new SimulatedMobileE2EEV2Peer(nacl.box.keyPair(), key.publicKey, hostId)
    assert(peer.acceptReady(JSON.parse(await roundTrip(peer.hello))))
    const rpc = async (payload) =>
      JSON.parse(peer.openText(await roundTrip(peer.sealText(JSON.stringify(payload)))))
    const auth = await rpc({
      type: 'e2ee_auth',
      v: 2,
      transcriptHashB64: peer.transcriptHashB64,
      deviceToken: device.token
    })
    assert.equal(auth.type, 'e2ee_authenticated')
    const check = () =>
      desktop.check(async (method, params) => {
        const id = randomUUID()
        const result = await rpc({ id, method, params })
        assert.equal(result.id, id)
        assert.equal(result.ok, true)
        return result.result
      })
    await check()
    return check
  }
  const check = await pair(broker, hosts[0])
  profiles.expireLocalCopy()
  const closing = (n) =>
    Promise.all(
      [hosts[n].phone, controls[n], data[n]].map((socket) =>
        once(socket, 'close', { signal: AbortSignal.timeout(12000) })
      )
    )
  return async (longRun) => {
    try {
      if (longRun) {
        assert(Date.now() > grants[0].expiresAt)
        assert.equal(refreshes, 1)
        assert.equal(grants.length, 2)
        assert(grants[1].at < grants[0].expiresAt)
        assert(grants[1].expiresAt > Date.now())
      } else {
        assert((await reconcile()) === broker)
      }
      assert(broker.isLive())
      await check()
      assert.equal(data.length, 1)
      assert.equal(controls.length, 1)
      console.log(
        `OK: broker invitation / same E2EE connection read new file across account rotation / automatic renewals: ${refreshes}`
      )
      current = await profiles.switchProfile()
      const [other] = await Promise.all([reconcile(), closing(0)])
      assert(!broker.isLive())
      assert.notEqual(other.hostId, broker.hostId)
      assert.notEqual(hosts[0].device.deviceId, hosts[1].device.deviceId)
      await pair(other, hosts[1])
      if (process.env.PRIVATE_TEST_INSTANCE_EXPIRY === '1') {
        client.expireSoon()
        assert((await reconcile()) === other)
        assert(other.isLive())
        const [state] = await Promise.all([
          once(events, 'settled', { signal: AbortSignal.timeout(12000) }),
          closing(1)
        ])
        assert.equal(state[0], 'offline')
        assert(client.privateInstanceExpired())
        assert(!other.isLive())
        coordinator.ensureLive()
        coordinator.reconcile()
        assert.equal((await coordinator.waitForReadiness(1000)).ready, false)
        assert.equal(coordinator.getActiveBroker(), null)
        assert.equal(controls.length, 2)
        assert.equal(data.length, 2)
        await profiles.logoutSecondary()
        console.log(
          'OK: signed instance expiry closed phone, control and data sockets; recovery and manual reconcile stayed offline'
        )
        return
      }
      assert((await reconcile()) === other)
      profiles.switchLocal()
      const [offline] = await Promise.all([reconcile('offline'), closing(1)])
      assert(!other.isLive() && offline === null && coordinator.getActiveBroker() === null)
      assert.equal(controls.length, 2)
      assert.equal(data.length, 2)
      await profiles.logoutSecondary()
      console.log(
        'OK: RelayAuthCoordinator / same identity retained / profile switch closed old sockets / new host and E2EE pairing / local profile offline'
      )
    } finally {
      stop()
    }
  }
}
