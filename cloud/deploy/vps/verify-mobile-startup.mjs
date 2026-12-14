import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { compileInstance } from './client.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const now = Date.now()
const later = now + 60_000
const until = now + 600_000
const issuer = 'https://cloud.mobile.test'
const documentUrl = `${issuer}/startup`
const manifestUrl = `${issuer}/.well-known/orca-instance.json`
const distribution = 'https://dist.mobile.test'
const indexUrl = `${distribution}/v1/releases/index.json`
const feedbackUrl = `${issuer}/v1/feedback`
const primary = 'https://relay.mobile.test'
const standby = 'https://backup.mobile.test'
const store = 'https://apps.apple.com/app/id123456789'
const mobileId = 'test.mobile.isolated'
const origins = {
  auth: issuer,
  console: issuer,
  support: issuer,
  distribution,
  relay: primary,
  connector: 'https://connect.mobile.test',
  push: 'https://push.mobile.test',
  content: 'https://files.attachments.invalid',
  share: 'https://share.mobile.test',
  projectOidc: 'https://oidc.mobile.test'
}

function signingPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).trim(),
    envelope(value) {
      const bytes = Buffer.from(JSON.stringify(value))
      return {
        payload: bytes.toString('base64url'),
        signature: sign(null, bytes, privateKey).toString('base64url')
      }
    }
  }
}

async function mobile(instanceId) {
  const config = signingPair()
  const release = signingPair()
  const manifest = (revision, relay = primary, expiresAt = until) =>
    config.envelope({
      schema: 1,
      revision,
      issuer,
      instanceId,
      expiresAt,
      origins: { ...origins, relay },
      releaseKey: release.publicKey,
      alternates: { relay: [standby] }
    })
  const directory = mkdtempSync(join(tmpdir(), 'mobile-public-'))
  const path = join(directory, 'config.pub')
  const pin = createHash('sha256').update(config.publicKey).digest('hex')
  writeFileSync(path, config.publicKey, { flag: 'wx' })
  let deployment
  try {
    deployment = compileInstance(directory, pin, mobileId, { envelope: manifest(1) })
  } finally {
    unlinkSync(path)
    rmdirSync(directory)
  }
  const result = await build({
    absWorkingDir: root,
    platform: 'browser',
    format: 'iife',
    globalName: 'client',
    bundle: true,
    write: false,
    metafile: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: root,
      contents: `
      export {prepareMobileInstance} from './mobile/src/private-instance'
      export {privateCloud, privateInstanceExpired, trustedRelayOrigin} from './src/shared/private-cloud/instance'
      export {appStoreUpdateSource} from './mobile/src/app-update/app-store-update-source'
      export {createGithubReleaseUpdateSource} from './mobile/src/app-update/github-release-update-source'
      export {submitConnectionDiagnostics} from './mobile/src/diagnostics/connection-diagnostics-submission'
    `
    },
    plugins: [
      {
        name: 'synthetic-public-root',
        setup(builder) {
          builder.onLoad({ filter: /private-cloud[\\/]deployment\.json$/ }, () => ({
            loader: 'json',
            contents: JSON.stringify(deployment)
          }))
        }
      }
    ]
  })
  assert(
    Object.keys(result.metafile.inputs).some((name) =>
      name.endsWith('/async-storage/lib/module/AsyncStorage.js')
    )
  )
  const common = { version: '1.2.3', publishedAt: now }
  const file = {
    name: 'private.apk',
    size: 1,
    sha256: '0'.repeat(64),
    sha512: Buffer.alloc(64).toString('base64')
  }
  const index = (revision, changes = {}) =>
    release.envelope({
      schema: 1,
      origin: distribution,
      mobileId,
      instanceId,
      revision,
      expiresAt: until,
      releases: [
        { ...common, channel: 'ios', tag: 'ios-v1.2.3', files: [], store },
        { ...common, channel: 'android', tag: 'android-v1.2.3', files: [file] }
      ],
      ...changes
    })
  return {
    key: `private-instance.${deployment.namespace}`,
    manifest,
    index,
    code: result.outputFiles[0].text
  }
}

async function exercise(context) {
  const first = await mobile('mobile-a')
  const second = await mobile('mobile-b')
  const counts = { starts: 0, manifest: 0, index: 0, feedback: 0, unexpected: 0 }
  const requests = { attempts: 0, policyErrors: 0, redirected: 0 }
  context.on('request', (request) => {
    if (request.redirectedFrom()) {
      requests.redirected++
    }
  })
  await context.addInitScript(
    ([manifest, index, feedback]) => {
      const send = globalThis.fetch.bind(globalThis)
      const audit = { attempts: 0, policyErrors: 0 }
      globalThis.requestAudit = audit
      globalThis.fetch = (input, options) => {
        audit.attempts++
        if (
          ![manifest, index, feedback].includes(input) ||
          options?.redirect !== 'error' ||
          options?.credentials !== 'omit'
        ) {
          audit.policyErrors++
        }
        return send(input, options)
      }
    },
    [manifestUrl, indexUrl, feedbackUrl]
  )
  const headers = { 'access-control-allow-origin': issuer, 'cache-control': 'no-store' }
  let reply, catalog, page
  async function respond(route, data) {
    if (data === 'offline') {
      return route.abort('internetdisconnected')
    }
    if (data === 'redirect') {
      return route.fulfill({
        status: 302,
        headers: { ...headers, location: 'https://elsewhere.invalid/' }
      })
    }
    return route.fulfill({ headers, json: data })
  }
  await context.route('**/*', async (route) => {
    const request = route.request()
    const target = `${request.method()} ${request.url()}`
    if (target === `GET ${documentUrl}` && request.isNavigationRequest()) {
      counts.starts++
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="icon" href="data:,">'
      })
    }
    if (target === `GET ${manifestUrl}`) {
      counts.manifest++
      return respond(route, reply)
    }
    if (target === `GET ${indexUrl}`) {
      counts.index++
      return respond(route, catalog)
    }
    if (target === `POST ${feedbackUrl}`) {
      counts.feedback++
      return route.fulfill({ status: 204 })
    }
    counts.unexpected++
    return route.abort()
  })
  const read = (key) => page.evaluate((k) => localStorage.getItem(k), key)
  async function closePage() {
    if (!page) {
      return
    }
    const audit = await page.evaluate(() => globalThis.requestAudit)
    requests.attempts += audit.attempts
    requests.policyErrors += audit.policyErrors
    await page.close()
  }
  async function boot(app, data, { at = later, save = false, corrupt = false } = {}) {
    await closePage()
    page = await context.newPage()
    page.setDefaultTimeout(12000)
    await page.clock.setFixedTime(at)
    await page.goto(documentUrl)
    await page.addScriptTag({ content: app.code })
    if (corrupt) {
      await page.evaluate((k) => localStorage.setItem(k, '{'), app.key)
    }
    const previous = await read(app.key)
    const before = { ...counts }
    reply = data
    const settled = save
      ? page.waitForFunction(
          ([key, serialized]) => localStorage.getItem(key) === serialized,
          [app.key, JSON.stringify(data)]
        )
      : page.waitForEvent(
          'console',
          (msg) =>
            msg.type() === 'warning' &&
            msg.text().includes('keeping current mobile service origins')
        )
    const [same] = await Promise.all([
      page.evaluate(async () => {
        const start = globalThis.client.prepareMobileInstance
        const one = start(),
          two = start()
        await Promise.all([one, two])
        return one === two
      }),
      settled
    ])
    assert(same)
    assert.deepEqual(counts, { ...before, manifest: before.manifest + 1 })
    assert.equal(await read(app.key), save ? JSON.stringify(data) : previous)
  }
  async function checkState(revision, relay, expired = false) {
    assert.deepEqual(
      await page.evaluate(
        ([a, b]) => {
          const c = globalThis.client
          return [
            c.privateCloud.revision,
            c.privateCloud.origins.relay,
            c.privateInstanceExpired(),
            c.trustedRelayOrigin(a),
            c.trustedRelayOrigin(b)
          ]
        },
        [primary, standby]
      ),
      [revision, relay, expired, !expired && relay === primary, !expired && relay === standby]
    )
  }
  async function checkUpdates(index) {
    catalog = index
    return page.evaluate(async () => {
      const c = globalThis.client
      const sources = [
        c.createGithubReleaseUpdateSource(fetch, 'android-v'),
        c.appStoreUpdateSource
      ]
      return Promise.all(
        sources.map((source) =>
          source.check('1.0.0', new AbortController().signal).catch((error) => error.message)
        )
      )
    })
  }
  const diagnostics = () =>
    page.evaluate(() =>
      globalThis.client.submitConnectionDiagnostics({
        report: 'fixture',
        platform: 'android',
        appVersion: '1.0.0'
      })
    )
  const rotated = first.manifest(2, standby, later)
  await boot(first, 'offline', { at: now })
  await checkState(1, primary)
  assert.equal(await read(first.key), null)
  assert.equal(await read(`${first.key}.release`), null)
  console.log(
    'OK: offline first launch uses only bundled signed origins; no persisted state required'
  )
  await boot(first, rotated, { at: now, save: true })
  await checkState(1, primary)
  await boot(first, 'offline', { at: now })
  await checkState(2, standby)
  console.log(
    'OK: single-flight startup, signed relay rotation on next cold start, cached offline use'
  )
  const expected = [
    { kind: 'available', version: '1.2.3', url: `${distribution}/releases/android-v1.2.3` },
    { kind: 'available', version: '1.2.3', url: store }
  ]
  const published = first.index(9)
  assert.deepEqual(await checkUpdates(published), expected)
  const floor = `${first.key}.release`
  const saved = JSON.stringify({ revision: 9, signature: published.signature })
  assert.equal(await read(floor), saved)
  assert.equal(counts.feedback, 0)
  assert.deepEqual(await diagnostics(), { ok: true })
  assert.equal(counts.feedback, 1)
  console.log(
    'OK: Android and iOS checks share one persisted floor; diagnostics only on submission'
  )
  for (const invalid of [
    'offline',
    'redirect',
    first.manifest(1),
    first.manifest(2),
    second.manifest(3),
    first.manifest(3, 'https://other.invalid'),
    first.manifest(3, primary, later)
  ]) {
    await boot(first, invalid)
    await checkState(2, standby, true)
  }
  const before = { ...counts }
  assert.deepEqual(await checkUpdates(published), Array(2).fill('private_distribution_unavailable'))
  assert.deepEqual(await diagnostics(), { ok: false, error: 'expired_instance_update' })
  assert.deepEqual(counts, before)
  await boot(first, first.manifest(3), { save: true })
  await checkState(2, standby, true)
  await boot(first, 'offline')
  await checkState(3, primary)
  console.log(
    'OK: expired floor retained offline and on redirect, rollback, conflict, foreign key, unpinned origin and expired replacement; restart recovery'
  )
  for (const [doc, error] of [
    [first.index(8), 'release_rollback'],
    [first.index(9, { releases: [] }), 'release_rollback'],
    [second.index(10), 'invalid_signature'],
    [first.index(10, { instanceId: 'mobile-b' }), 'invalid_release_index'],
    [first.index(10, { expiresAt: later }), 'invalid_release_index']
  ]) {
    assert.deepEqual(await checkUpdates(doc), Array(2).fill(error))
    assert.equal(await read(floor), saved)
  }
  for (const failure of ['offline', 'redirect']) {
    const n = counts.index
    const failures = await checkUpdates(failure)
    assert(
      failures.every(
        (message) => typeof message === 'string' && message.includes('Failed to fetch')
      )
    )
    assert.equal(counts.index, n + 2)
    assert.equal(await read(floor), saved)
  }
  assert.deepEqual(await checkUpdates(published), expected)
  console.log(
    'OK: persisted release floor rejects stale, conflicting, wrong-key, wrong-instance and expired indexes; no redirect or offline fallback'
  )
  await boot(second, 'offline', { corrupt: true })
  await checkState(1, primary)
  assert.deepEqual(await checkUpdates(second.index(1)), expected)
  assert.equal(await read(floor), saved)
  assert.equal(JSON.parse(await read(`${second.key}.release`)).revision, 1)
  await boot(first, 'offline')
  await checkState(3, primary)
  assert.deepEqual(await checkUpdates(first.index(10)), expected)
  assert.equal(JSON.parse(await read(floor)).revision, 10)
  await page.evaluate((key) => localStorage.setItem(key, '{}'), floor)
  await boot(first, 'offline')
  assert.deepEqual(await checkUpdates(first.index(11)), Array(2).fill('release_rollback'))
  assert.equal(await read(floor), '{}')
  await closePage()
  assert.equal(requests.attempts, counts.manifest + counts.index + counts.feedback)
  assert.equal(requests.policyErrors, 0)
  assert.equal(requests.redirected, 0)
  assert.equal(counts.unexpected, 0)
  assert.equal(counts.starts, counts.manifest)
  console.log(
    'OK: malformed cache uses signed bundle; two namespaces isolated on same browser origin; release floor advances'
  )
  console.log(
    'OK: corrupt persisted release floor blocks updates; fetch attempts match routes with omit/error'
  )
  console.log('OK: isolated browser web adapter only', JSON.stringify({ ...counts, ...requests }))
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
  console.log('Chromium', browser.version())
  await exercise(
    await browser.newContext({ viewport: { width: 900, height: 600 }, serviceWorkers: 'block' })
  )
} finally {
  await browser.close()
}
