import { build } from 'esbuild'
import { createHash, sign } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { initialize } from './init.mjs'
import { compileInstance } from './client.mjs'
import { signUpdate } from './sign-instance.mjs'
import { verifyConnectorWake } from './verify-connector-wake.mjs'
import { verifyPushLifetime } from './verify-push-lifetime.mjs'
const root = fileURLToPath(new URL('../../../', import.meta.url))
const sandbox = mkdtempSync(join(tmpdir(), 'private-instance-'))
const file = (name) => join(sandbox, name)
let buildDir = sandbox
const bundleFile = (name) => join(buildDir, name + '.cjs')
const read = (name) => readFileSync(file(name), 'utf8')
const original = readFileSync(join(root, 'src/shared/private-cloud/deployment.json'), 'utf8')
const appId = 'net.example.isolated'
async function bundle(config, name) {
  const outfile = bundleFile(name)
  await build({
    platform: 'node',
    format: 'cjs',
    bundle: true,
    outfile,
    stdin: {
      resolveDir: root,
      contents: `
 export * from './src/shared/private-cloud/instance'
 export * from './src/shared/private-cloud/instance-home'
 export { getDefaultUserDataPath, tryReadMetadata } from './src/cli/runtime/profile/metadata'
 export { resolveLaunchUserDataPath, pinServeUserDataPath } from './src/cli/runtime/profile/launch-user-data-path'
 export { checkServeUserDataPath } from './src/main/startup/serve-launch/serve-user-data-path-guard'
 export { resolveUserDataPath } from './src/main/orcad/host-runtime/orcad-app-paths'
 export { orcadCredentialRoot, migratePlaintextCredentials } from './src/main/orcad/credentials/orcad-plaintext-credential-migration'
 export { getWorkspaceTokenPath } from './src/main/linear/accounts/linear-credential-paths'
 export { getTokenDir as getJiraTokenDir } from './src/main/jira/site-credential-store'
 export { getSecretPath as getBitbucketSecretPath } from './src/main/bitbucket/credential-store'
 export { defaultTelegramCredentialStorePath } from './src/main/telegram/telegram-credential-store'
 export { defaultTelegramStatePath } from './src/main/telegram/telegram-state-store'
 export { defaultLarkCredentialStorePath } from './src/main/lark/lark-credential-store'
 export { botToolCredentialsPath } from './src/main/bots/bot-tool-credentials'
 export { listGoogleAccounts } from './src/main/google/google-credential-store'
 export { miniMaxApiKeyEnvelopeFile } from './src/main/minimax/minimax-api-key-store'
 export { getOrcaProfileDataFile, getOrcaProfileStateDatabaseFile } from './src/shared/orca-profiles/profile-state-storage-paths'
 export { buildProfileStateCutoverFixture } from './src/main/persistence/profile-state-cutover-fixture'
 export { getDefaultPersistedState } from './src/shared/orca-profiles/constants'
 export { migrateProfileStateToSqlite } from './src/main/persistence/profile-state/startup/profile-state-migration'
 export { ProfileStateSqliteAuthority } from './src/main/persistence/profile-state/profile-state-sqlite-authority'
 export * from './src/main/startup/private-instance'
 export * from './src/main/orca-profiles/cloud-auth/profile-cloud-auth-config'
 export * from './src/main/connector-cloud/connector-origin'
 export { PrivateInstanceLifetime } from './src/main/startup/private-instance-lifetime'
 export { DesktopPushService } from './src/main/runtime/push/desktop-push-service'
 export { PushUnregisterOutbox } from './src/main/runtime/push/push-unregister-outbox'
 export { loadOrCreateE2EEKeypair } from './src/main/runtime/rpc/server/pairing/e2ee-keypair'
 export { loadWindowsSecurity } from './src/shared/secure-storage/windows-security-addon'
 export { findSecureDaclViolation } from './src/shared/secure-storage/windows-secure-dacl'
 export { buildPushChallengeFixture } from './src/main/runtime/push/push-host-challenge-fixtures'
 export { deriveRelayHostId } from './src/main/runtime/mobile-cloud-relay/director/relay-http-client'
 export { ConnectorWakeChannel } from './src/main/connector-cloud/connector-wake-channel'
 export { openConnectorWakeSocket } from './src/main/connector-cloud/connector-wake-socket'
 export { CONNECTOR_WAKE_FRAME } from './cloud/packages/connector-contract/src/wake-messages'
 export { fetchRelayRegionCatalog } from './src/main/runtime/mobile-cloud-relay/region-selection/relay-region-catalog-fetch'
 export { probeRelayOrigin } from './src/main/runtime/mobile-cloud-relay/region-selection/relay-region-probe'
 export { exchangeRelayAuthorization, requestRelayAssignment } from './src/main/runtime/mobile-cloud-relay/director/relay-http-client'
 export {default as mobile} from './mobile/app.config.js'
 `
    },
    plugins: [
      {
        name: 'test-build',
        setup(b) {
          b.onLoad({ filter: /private-cloud[\\/]deployment\.json$/ }, () => ({
            contents: JSON.stringify(config),
            loader: 'json'
          }))
        }
      }
    ]
  })
  return createRequire(import.meta.url)(outfile)
}
try {
  if (process.platform === 'win32') {
    // A bundled desktop module resolves its trusted checkout two levels above the bundle.
    mkdirSync(join(root, 'out'), { recursive: true })
    buildDir = mkdtempSync(join(root, 'out', 'verify-private-'))
  }
  initialize(file('instance'), 'example.test', 'content.invalid', process.env.OPENSSL_BIN)
  const pin = createHash('sha256').update(read('instance/public/config.pub').trim()).digest('hex')
  const key = file('instance/offline/config.key')
  const expiresAt = Date.now() + 86400000
  const origins = {
    relay: 'https://new-relay.example.test',
    push: 'https://new-push.example.test',
    connector: 'https://new-connect.example.test'
  }
  const alternates = Object.fromEntries(Object.entries(origins).map(([k, v]) => [k, [v]]))
  const base = signUpdate(
    file('instance/public'),
    key,
    pin,
    appId,
    { revision: 2, expiresAt, alternates },
    file('v2')
  )
  const next = signUpdate(
    file('v2'),
    key,
    pin,
    appId,
    { revision: 3, expiresAt, origins },
    file('v3')
  )
  assert.throws(() => compileInstance(file('v2'), '0'.repeat(64), appId))
  assert.throws(() => compileInstance(file('v2'), pin, 'dev.orca.app'))
  const app = await bundle(base, 'boot')
  if (buildDir !== sandbox)
    writeFileSync(file('boot.cjs'), readFileSync(bundleFile('boot')), { flag: 'wx' })
  execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL('./verify-profile-isolation.mjs', import.meta.url)),
      file('boot.cjs'),
      base.namespace
    ],
    {
      cwd: sandbox,
      windowsHide: true,
      timeout: 15000,
      stdio: 'inherit',
      env: {
        SystemRoot: process.env.SystemRoot,
        ORCA_BACKGROUND_LAUNCH: '1',
        HOME: sandbox,
        USERPROFILE: sandbox,
        APPDATA: file('appdata'),
        XDG_CONFIG_HOME: file('config'),
        XDG_DATA_HOME: file('xdg')
      }
    }
  )
  const cache = file('data/manifest.json')
  const calls = []
  function download(envelope) {
    return async (url, options) => {
      calls.push(url)
      assert.equal(options.redirect, 'error')
      assert.equal(options.credentials, 'omit')
      return Response.json(envelope)
    }
  }
  const signed = (overrides) => {
    const data = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(next.bundle.payload, 'base64url').toString()),
        ...overrides
      })
    )
    return {
      payload: data.toString('base64url'),
      signature: sign(null, data, readFileSync(key)).toString('base64url')
    }
  }
  assert(Object.isFrozen(app.pinnedInstance.alternates))
  assert.deepEqual(app.privateCloud.projectReports, {})
  assert(Object.isFrozen(app.privateCloud.projectReports))
  const changedReports = { reports: 'https://reports.example.test' }
  assert.throws(
    () => app.activateInstance(signed({ revision: 4, projectReports: changedReports })),
    /untrusted_project_reports/
  )
  await assert.rejects(
    bundle({ ...base, projectReports: changedReports }, 'tampered-reports'),
    /untrusted_project_reports/
  )
  for (const origin of [
    base.issuer,
    origins.relay,
    'https://login.onorca.dev',
    'https://orca.dev.',
    'https://example.test/report',
    'http://reports.example.test'
  ]) {
    const envelope = signed({
      revision: base.revision,
      origins: base.origins,
      alternates,
      projectReports: { reports: origin }
    })
    assert.throws(() => compileInstance(file('v2'), pin, appId, { envelope }), /project report/)
  }
  assert(Object.isFrozen(app.pinnedInstance.alternates.relay))
  await assert.rejects(
    bundle(
      { ...base, alternates: { ...alternates, relay: ['https://other.example.test'] } },
      'changed'
    ),
    /untrusted_alternates/
  )
  await assert.rejects(bundle({ ...base, alternates: {} }, 'removed'), /untrusted_alternates/)
  for (const [index, unsafe] of [
    'https://relay.onorca.dev',
    'https://orca.dev.:444',
    base.issuer
  ].entries()) {
    const altered = { ...alternates, relay: [unsafe] }
    const envelope = signed({ revision: base.revision, origins: base.origins, alternates: altered })
    await assert.rejects(
      bundle({ ...base, alternates: altered, bundle: envelope }, `invalid-${index}`),
      /invalid_private_origin|duplicate_service_origin/
    )
  }
  assert.deepEqual(
    (await Promise.all([1, 2].map(() => app.stageInstance(cache, download(next.bundle))))).sort(),
    ['current', 'staged']
  )
  assert.equal(app.privateOrigins.relay, base.origins.relay)
  for (const invalid of [
    base.bundle,
    { ...base.bundle, signature: next.bundle.signature },
    signed({ expiresAt }),
    signed({ revision: 4, expiresAt: 1 }),
    signed({ revision: 4, instanceId: 'other' }),
    signed({ revision: 4, releaseKey: base.configKey }),
    signed({ revision: 4, origins: { ...next.origins, relay: 'https://relay.onorca.dev' } })
  ].filter((x) => x.payload !== next.bundle.payload))
    await assert.rejects(app.stageInstance(cache, download(invalid)))
  await assert.rejects(
    app.stageInstance(cache, download(signed({ expiresAt: expiresAt + 1 }))),
    /conflicting_revision/
  )
  await assert.rejects(
    app.stageInstance(cache, async () => Response.redirect('https://example.invalid'))
  )
  await assert.rejects(
    app.stageInstance(cache, async () => {
      throw new Error('offline')
    })
  )
  app.restoreInstance(JSON.parse(read('data/manifest.json')))
  const env = {
    ORCA_CLOUD_API_URL: 'https://login.onorca.dev',
    ORCA_PUSH_GATEWAY_URL: 'https://push.onorca.dev',
    ORCA_CONNECTOR_URL: 'https://connector.orca.dev',
    ORCA_RELAY_URL: 'https://relay.onorca.dev'
  }
  for (const packaged of [false, true]) {
    const { config } = app.getOrcaCloudAuthConfig(env, packaged, true)
    assert.equal(config.apiBaseUrl, base.issuer)
    assert.equal(config.relayDirectorUrl, origins.relay)
    assert.equal(app.resolveConnectorOrigin(env, packaged), origins.connector)
    assert.equal(app.getOrcaPushGatewayUrl(env, packaged), origins.push)
  }
  assert.throws(() => app.checkRelayOrigin(base.origins.relay))
  const home = app.instanceHome(file('old-data'))
  assert.notEqual(home, file('old-data'))
  assert.equal(home, app.instanceHome(home))
  const expired = signed({ revision: 5, expiresAt: 1 })
  const host = file('host')
  const hostCache = join(
    host,
    `orca-private-${base.namespace}`,
    'private-cloud',
    `${base.namespace}.json`
  )
  const coldStart = (revision, expectedOrigins, response, disabled = false) => {
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./verify-host-config.mjs', import.meta.url)), file('boot.cjs')],
      {
        cwd: sandbox,
        windowsHide: true,
        timeout: 15000,
        stdio: ['pipe', 'inherit', 'inherit'],
        input: JSON.stringify({
          revision,
          expectedOrigins,
          response,
          disabled,
          issuer: base.issuer
        }),
        env: {
          SystemRoot: process.env.SystemRoot,
          HOME: sandbox,
          USERPROFILE: sandbox,
          ORCA_BACKGROUND_LAUNCH: '1',
          ORCA_USER_DATA: host,
          ORCA_USER_DATA_PATH: file('unrelated-desktop'),
          ORCA_CLOUD_API_URL: 'https://login.onorca.dev',
          ORCA_RELAY_URL: 'https://relay.onorca.dev',
          ORCA_CONNECTOR_URL: 'https://connector.orca.dev',
          ORCA_PUSH_GATEWAY_URL: 'https://push.onorca.dev'
        }
      }
    )
  }
  coldStart(base.revision, base.origins, next.bundle)
  assert.deepEqual(JSON.parse(readFileSync(hostCache, 'utf8')), next.bundle)
  coldStart(next.revision, next.origins, null)
  coldStart(next.revision, next.origins, base.bundle)
  assert.deepEqual(JSON.parse(readFileSync(hostCache, 'utf8')), next.bundle)
  writeFileSync(hostCache, JSON.stringify(expired))
  coldStart(5, next.origins, signed({ revision: 4 }), true)
  assert.deepEqual(JSON.parse(readFileSync(hostCache, 'utf8')), expired)
  const recovery = signed({ revision: 6 })
  coldStart(5, next.origins, recovery, true)
  assert.deepEqual(JSON.parse(readFileSync(hostCache, 'utf8')), recovery)
  coldStart(6, next.origins, null)
  console.log(
    'OK: six independent host configuration boots / offline and expired cache / rollback rejected / signed recovery'
  )
  writeFileSync(cache, JSON.stringify(expired))
  app.restoreInstance(expired)
  assert.equal(app.getOrcaCloudAuthConfig(env, true, true).configured, false)
  await assert.rejects(app.stageInstance(cache, download(signed({ revision: 4 }))))
  assert.equal(await app.stageInstance(cache, download(signed({ revision: 6 }))), 'staged')
  app.restoreInstance(JSON.parse(read('data/manifest.json')))
  assert.equal(app.privateCloud.revision, 6)
  await verifyConnectorDeadline(app, signed)
  await verifyConnectorWake(app, signed)
  await verifyPushLifetime(app, signed, file('push-host'))
  assert.deepEqual([...new Set(calls)], [base.issuer + '/.well-known/orca-instance.json'])
  process.env.ORCA_PRIVATE_GOOGLE_SERVICES = file('firebase.json')
  const mobile = (project) => {
    writeFileSync(
      file('firebase.json'),
      JSON.stringify({
        project_info: { project_id: project },
        client: [{ client_info: { android_client_info: { package_name: appId } } }]
      })
    )
    return app.mobile({ config: {} })
  }
  assert.throws(() => mobile('onorca-cloud'))
  assert.equal(mobile('isolated-app').android.package, appId)
  assert.equal(
    readFileSync(join(root, 'src/shared/private-cloud/deployment.json'), 'utf8'),
    original
  )
  console.log(
    'OK: isolated build / signed alternates / concurrent staging / restart / expiry floor and recovery / offline / environment isolation / private mobile identity; official manifest requests: 0'
  )
} finally {
  if (buildDir !== sandbox) rmSync(buildDir, { recursive: true, force: true })
  rmSync(sandbox, { recursive: true, force: true })
}

async function verifyConnectorDeadline(app, signed) {
  const { connector, auth } = app.privateOrigins
  const attempted = []
  let expired = 0
  const lifetime = new app.PrivateInstanceLifetime(() => expired++)
  const pending = (url, init) => {
    attempted.push(url)
    assert.equal(init.redirect, 'error')
    return new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
    })
  }
  const send = lifetime.bind('connector', pending)
  const mint = lifetime.bind('auth', pending)
  await assert.rejects(send(auth), /private_connector_unavailable/)
  await assert.rejects(mint(connector), /private_connector_unavailable/)
  const controller = new AbortController()
  const cancelled = send(connector, { signal: controller.signal })
  controller.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
  assert.equal(lifetime.blocked(), false)
  app.activateInstance(signed({ revision: 7, expiresAt: Date.now() + 1000 }))
  lifetime.arm()
  const timeout = setTimeout(() => {
    throw new Error('Connector lifetime did not cancel outstanding requests')
  }, 5000)
  try {
    await Promise.all([
      assert.rejects(send(connector), { name: 'AbortError' }),
      assert.rejects(mint(auth), { name: 'AbortError' })
    ])
    assert.equal(expired, 1)
    assert(lifetime.blocked())
    await assert.rejects(send(connector), /private_connector_unavailable/)
    await assert.rejects(mint(auth), /private_connector_unavailable/)
    assert.deepEqual(attempted, [connector, connector, auth])
    console.log(
      'OK: private Connector deadline cancels outstanding calls and refuses retries / caller abort preserved / exact service origin'
    )
  } finally {
    clearTimeout(timeout)
    lifetime.stop()
  }
}
