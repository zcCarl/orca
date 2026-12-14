import assert from 'node:assert/strict'
import { createHash, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { otp } from '../../apps/private-api/dist/core.js'
import { consoleEdge } from './verify-relay-edge.mjs'

export async function launchApprovalBrowser({
  issuer,
  state,
  email,
  password,
  enrolledAt,
  secret,
  edge = consoleEdge(),
  cleanups
}) {
  if (!edge) return null
  assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
  assert.equal(issuer, `https://${edge.host}`)
  assert.equal(email, 'owner@example.test')
  const key = new X509Certificate(edge.ca).publicKey.export({ type: 'spki', format: 'der' })
  const pin = createHash('sha256').update(key).digest('base64')
  const received = Promise.withResolvers()
  let used = false
  const listener = createServer((req, res) => {
    const url = new URL(req.url, redirectUri)
    if (
      used ||
      req.method !== 'GET' ||
      url.origin !== callbackOrigin ||
      url.pathname !== '/auth/callback' ||
      url.searchParams.get('state') !== state ||
      !url.searchParams.get('code')
    ) {
      res.writeHead(400).end()
      return
    }
    used = true
    res
      .writeHead(200, {
        'content-type': 'text/plain',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer'
      })
      .end('OK')
    received.resolve({ redirect: url.href })
  })
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const callbackOrigin = `http://127.0.0.1:${listener.address().port}`
  const redirectUri = callbackOrigin + '/auth/callback'
  cleanups.push(async () => {
    listener.closeAllConnections()
    await new Promise((done) => listener.close(done))
  })
  const owned = await chromium.launchServer({
    host: '127.0.0.1',
    port: 0,
    headless: true,
    executablePath: process.env.PRIVATE_TEST_CHROME || undefined,
    args: [
      '--no-proxy-server',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--no-first-run',
      `--host-resolver-rules=MAP ${edge.host}:443 127.0.0.1:${edge.port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
      `--ignore-certificate-errors-spki-list=${pin}`
    ]
  })
  const child = owned.process()
  const exited = once(child, 'exit')
  let closing
  const close = () =>
    (closing ??= (async () => {
      // Some Chromium builds wait indefinitely for a Windows utility process on exit.
      const fallback = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill()
      }, 5000)
      try {
        await owned.close().catch((error) => {
          if (child.exitCode === null && child.signalCode === null) throw error
        })
        await exited
      } finally {
        clearTimeout(fallback)
      }
    })())
  cleanups.push(close)
  const browser = await chromium.connect(owned.wsEndpoint())
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    locale: 'zh-CN',
    serviceWorkers: 'block'
  })
  let external = 0
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (
      url.origin === issuer ||
      (url.origin === callbackOrigin && url.pathname === '/auth/callback')
    )
      return route.continue()
    external++
    return route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  async function submit(name, path) {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === issuer + path && r.request().method() === 'POST'),
      page.getByRole('button', { name, exact: true }).click()
    ])
    assert.equal(response.status(), 200)
    const peer = await response.serverAddr()
    assert.equal(peer?.ipAddress, '127.0.0.1')
    assert.equal(peer?.port, edge.port)
  }
  async function open(url) {
    assert(new URL(url).origin === issuer)
    const response = await page.goto(String(url))
    assert.equal(response?.status(), 200)
    assert.equal(response.headers()['cache-control'], 'no-store')
  }
  async function shot() {
    const cdp = await context.newCDPSession(page)
    try {
      const capture = await cdp.send('Page.captureScreenshot', { format: 'png' })
      assert(Buffer.from(capture.data, 'base64').length > 5000)
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    } finally {
      await cdp.detach()
    }
  }
  await open(issuer + '/console')
  await page.locator('input[name=email]').fill(email)
  await page.locator('input[name=password]').fill(password)
  // Enrollment already consumed this TOTP interval.
  await delay(Math.max(0, (enrolledAt + 1) * 30000 - Date.now()))
  await page.locator('input[name=otp]').fill(otp(secret, Math.floor(Date.now() / 30000)))
  await submit('登录', '/v1/web/login')
  return {
    redirectUri,
    async desktop(url) {
      await open(url)
      await page.getByRole('button', { name: '确认登录', exact: true }).waitFor()
      await shot()
      await submit('确认登录', '/v1/web/approve')
      const result = await Promise.race([received.promise, delay(10000, null, { ref: false })])
      assert(result, 'Desktop callback was not received')
      return result
    },
    async server(req, allow = true) {
      await page.setViewportSize({ width: 390, height: 844 })
      await open(req.verificationUrl)
      await page
        .getByText(req.userCode)
        .waitFor()
        .catch(() => {
          throw new Error('Device approval code did not match')
        })
      await shot()
      await submit(allow ? '确认登录' : '拒绝', '/v1/web/approve')
      await page.getByText(allow ? '已批准登录' : '已拒绝登录').waitFor()
      assert.equal(external, 0)
      if (!allow) return
      if (used) {
        await context.close()
        await close()
      }
      console.log(
        used
          ? 'OK: Caddy browser MFA / desktop callback and state / host code approval / CDP 1280x860 + 390x844 / no external page requests'
          : 'OK: browser MFA / host code approval / CDP 390x844 / no external page requests'
      )
    }
  }
}
