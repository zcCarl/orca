import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const now = Date.now()
const issuer = 'https://cloud.updates.test'
const distribution = 'https://dist.updates.test'
const android = `${distribution}/releases/android-v2`
const ios = 'https://apps.apple.com/app/id123456789'
const previous = { version: '9.0.0', url: 'https://github.com/stablyai/orca/releases' }
const mobileId = 'test.updates.mobile'
const version = '2.0.0'
const origins = {
  auth: issuer,
  console: issuer,
  support: issuer,
  distribution,
  relay: 'https://relay.updates.test',
  push: 'https://push.updates.test',
  connector: 'https://connect.updates.test',
  share: 'https://share.updates.test',
  content: 'https://files.attachments.invalid',
  projectOidc: 'https://oidc.updates.test'
}
function signer() {
  const pair = generateKeyPairSync('ed25519')
  return {
    pem: pair.publicKey.export({ format: 'pem', type: 'spki' }).trim(),
    wrap(data) {
      const raw = Buffer.from(JSON.stringify(data))
      return {
        payload: raw.toString('base64url'),
        signature: sign(null, raw, pair.privateKey).toString('base64url')
      }
    }
  }
}
async function app(namespace) {
  const config = signer(),
    release = signer()
  const manifest = {
    schema: 1,
    instanceId: namespace,
    issuer,
    origins,
    revision: 1,
    releaseKey: release.pem,
    expiresAt: now + 600_000
  }
  const deployment = namespace
    ? {
        ...manifest,
        kind: 'selfHosted',
        mobileId,
        namespace,
        configKey: config.pem,
        bundle: config.wrap(manifest)
      }
    : { kind: 'upstream' }
  const { outputFiles } = await build({
    platform: 'browser',
    bundle: true,
    format: 'iife',
    globalName: 'client',
    write: false,
    stdin: {
      resolveDir: root,
      contents: `
      export {isOrcaCloudSignInPage,isSameOrcaCloudOrigin} from './src/shared/orca-account-server-sign-in'
      export {prepareMobileInstance} from './mobile/src/private-instance'
      export * from './mobile/src/storage/app-update-preferences'
      export {canOpenAppUpdate} from './mobile/src/app-update/verified-update'
      export {appStoreUpdateSource} from './mobile/src/app-update/app-store-update-source'
      export {createGithubReleaseUpdateSource} from './mobile/src/app-update/github-release-update-source'
      export {createAppUpdateChecker} from './mobile/src/app-update/app-update-checker'
    `
    },
    plugins: [
      {
        name: 'test-public-key',
        setup(builder) {
          builder.onLoad({ filter: /private-cloud[\\/]deployment\.json$/ }, () => ({
            loader: 'json',
            contents: JSON.stringify(deployment)
          }))
        }
      }
    ]
  })
  return {
    code: outputFiles[0].text,
    cache: `orca:appUpdate:${namespace}:${mobileId}:latest`,
    floor: `private-instance.${namespace}.release`,
    index(revision, store = ios) {
      return release.wrap({
        schema: 1,
        origin: distribution,
        mobileId,
        instanceId: namespace,
        revision,
        expiresAt: now + 60_000,
        releases: [
          {
            channel: 'android',
            tag: 'android-v2',
            version,
            publishedAt: now,
            files: [
              {
                name: 'mobile.apk',
                size: 1,
                sha256: '0'.repeat(64),
                sha512: Buffer.alloc(64).toString('base64')
              }
            ]
          },
          { channel: 'ios', tag: 'ios-v2', version, publishedAt: now, files: [], store }
        ]
      })
    }
  }
}
async function run(browser) {
  const a = await app('1234567890abcdef'),
    b = await app('1234567890abcde0'),
    stock = await app(null)
  const context = await browser.newContext({
    viewport: { width: 900, height: 600 },
    serviceWorkers: 'block'
  })
  let unexpected = 0,
    checks = 0,
    starts = 0,
    page,
    index
  await context.route('**/*', (route) => {
    const request = route.request()
    if (request.url() === `${issuer}/test` && request.isNavigationRequest()) {
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="icon" href="data:,">'
      })
    }
    if (request.url() === `${issuer}/.well-known/orca-instance.json`) {
      starts++
      return route.abort('internetdisconnected')
    }
    if (request.url() === `${distribution}/v1/releases/index.json` && request.method() === 'GET') {
      checks++
      return route.fulfill({ headers: { 'access-control-allow-origin': issuer }, json: index })
    }
    unexpected++
    return route.abort()
  })
  async function boot(target, at = now) {
    await page?.close()
    page = await context.newPage()
    page.setDefaultTimeout(10000)
    await page.clock.setFixedTime(at)
    await page.goto(`${issuer}/test`)
    await page.addScriptTag({ content: target.code })
    const offline =
      target === stock
        ? null
        : page.waitForEvent('console', (msg) =>
            msg.text().includes('keeping current mobile service origins')
          )
    await page.evaluate(() => globalThis.client.prepareMobileInstance())
    await offline
  }
  const get = (key) => page.evaluate((k) => localStorage.getItem(k), key)
  const put = (key, raw) => page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, raw])
  const load = (os = 'android', current = '1.0.0') =>
    page.evaluate(
      ([platform, installed]) => globalThis.client.loadAppUpdatePreferences(platform, installed),
      [os, current]
    )
  const allowed = (url) => page.evaluate((value) => globalThis.client.canOpenAppUpdate(value), url)
  async function check(os, doc) {
    index = doc
    return page.evaluate(async (platform) => {
      const c = globalThis.client
      const checker = c.createAppUpdateChecker({
        source:
          platform === 'ios'
            ? c.appStoreUpdateSource
            : c.createGithubReleaseUpdateSource(fetch, 'android-v'),
        installedVersion: '1.0.0',
        now: Date.now,
        setTimer: setTimeout.bind(window),
        clearTimer: clearTimeout.bind(window),
        loadPreferences: () => c.loadAppUpdatePreferences(platform, '1.0.0'),
        saveCheck: c.saveAppUpdateCheck,
        saveDismissedVersion: c.saveDismissedAppUpdateVersion
      })
      return checker.checkNow()
    }, os)
  }
  await boot(stock)
  await page.evaluate(async (old) => {
    await globalThis.client.saveAppUpdateCheck(Date.now(), old)
    await globalThis.client.saveDismissedAppUpdateVersion(old.version)
  }, previous)
  const before = await load()
  assert.deepEqual(before, {
    latest: previous,
    dismissedVersion: previous.version,
    lastCheckedAt: now
  })
  const empty = { latest: null, dismissedVersion: null, lastCheckedAt: null }
  await boot(a)
  assert.deepEqual(await load(), empty)
  assert.equal(await allowed(previous.url), false)
  const verifyApproval = async (active) => {
    const allowed = await page.evaluate((auth) => {
      const c = globalThis.client
      const authorizeEndpoint = `${auth}/v1/desktop/auth/authorize`
      return [
        c.isOrcaCloudSignInPage(`${auth}/device?request=fixture`),
        c.isSameOrcaCloudOrigin({ authorizeEndpoint, authorizeOrigin: auth }, authorizeEndpoint),
        c.isOrcaCloudSignInPage('https://login.onorca.dev/device'),
        c.isOrcaCloudSignInPage('https://relay.updates.test/device')
      ]
    }, issuer)
    assert.deepEqual(allowed, [active, active, false, false])
  }
  await verifyApproval(true)
  const doc = a.index(3)
  assert.equal(await check('android', doc), 'available')
  assert.equal(await allowed(android), true)
  assert.equal(await allowed(ios), false)
  assert.equal(await allowed(previous.url), false)
  assert.deepEqual(JSON.parse(await get(a.cache)), doc)
  await page.evaluate((v) => globalThis.client.saveDismissedAppUpdateVersion(v), version)
  const savedFloor = await get(a.floor)
  await boot(b)
  assert.deepEqual(await load(), empty)
  assert.equal(await check('ios', b.index(1)), 'available')
  assert.equal(await allowed(ios), true)
  assert.equal(await allowed(android), false)
  console.log(
    'OK: legacy, independent Android and iOS caches and dismissal state on one storage origin'
  )
  await boot(a)
  assert.deepEqual(await load(), {
    latest: { version, url: android },
    dismissedVersion: version,
    lastCheckedAt: now
  })
  assert.equal(await allowed(android), true)
  assert.equal((await load('android', version)).latest, null)
  assert.equal(await allowed(android), false)
  await boot(b)
  assert.deepEqual((await load('ios')).latest, { version, url: ios })
  assert.equal(await allowed(ios), true)
  await page.clock.setFixedTime(now + 60_000)
  assert.equal(await allowed(ios), false)
  await boot(b, now + 60_000)
  assert.deepEqual(await load('ios'), empty)
  console.log(
    'OK: offline signed cache, installed-version selection and expiry at open and cold start'
  )
  for (const value of [
    previous,
    b.index(3),
    a.index(2),
    a.index(4),
    a.index(3, `${ios}/different`),
    { ...doc, signature: b.index(3).signature }
  ]) {
    await boot(a)
    await put(a.cache, JSON.stringify(value))
    assert.deepEqual(await load(), { ...empty, dismissedVersion: version })
    assert.equal(await get(a.floor), savedFloor)
    assert.equal(await allowed(android), false)
  }
  await put(a.cache, JSON.stringify(doc))
  await page.evaluate((k) => localStorage.removeItem(k), a.floor)
  await boot(a)
  assert.equal((await load()).latest, null)
  assert.equal(await get(a.floor), null)
  await put(a.floor, savedFloor)
  assert.equal((await load()).latest.url, android)
  assert.equal(await check('ios', a.index(4, 'https://apps.apple.com/app/id6766130217/')), 'failed')
  assert.equal(await allowed(android), false)
  assert.equal(await allowed('https://apps.apple.com/app/id6766130217/'), false)
  console.log(
    'OK: unsigned, foreign, lower, unconfirmed, conflicting, invalid and missing floor cases blocked; superseded link and retired store listing refused'
  )
  await page.clock.setFixedTime(now + 600_000)
  await verifyApproval(false)
  console.log(
    'OK: private approval and authorization origins pinned while live and refused at expiry'
  )
  await boot(stock)
  assert.deepEqual(await load(), before)
  assert.equal(await allowed(previous.url), true)
  assert.equal(unexpected, 0)
  assert.equal(checks, 3)
  console.log(
    'OK: upstream preferences untouched; synthetic network only',
    JSON.stringify({ starts, checks, unexpected })
  )
}
assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PRIVATE_TEST_CHROME,
  args: [
    '--no-proxy-server',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--no-first-run',
    '--host-resolver-rules=MAP * ~NOTFOUND'
  ]
})
try {
  await run(browser)
} finally {
  await browser.close()
}
