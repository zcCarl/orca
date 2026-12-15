import assert from 'node:assert/strict'
import { createHash, X509Certificate } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { sharingEdge } from './verify-relay-edge.mjs'

export async function withSharingBrowser(service, run) {
  const edge = sharingEdge()
  if (!edge) return run(null)
  assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
  const [share, content] = edge.hosts.map((site) => `https://${site}`)
  assert.equal(service.origins.share, share)
  assert.equal(service.origins.content, content)
  const key = new X509Certificate(edge.ca).publicKey.export({ type: 'spki', format: 'der' })
  const pin = createHash('sha256').update(key).digest('base64')
  const rules = edge.hosts.map((site) => `MAP ${site}:443 127.0.0.1:${edge.port}`)
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PRIVATE_TEST_CHROME || undefined,
    args: [
      '--no-proxy-server',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--no-first-run',
      `--host-resolver-rules=${rules.join(', ')}, MAP * ~NOTFOUND`,
      `--ignore-certificate-errors-spki-list=${pin}`
    ]
  })
  try {
    const context = await browser.newContext({
      viewport: { width: 1024, height: 768 },
      serviceWorkers: 'block',
      acceptDownloads: true
    })
    let outside = 0
    await context.route('**/*', (route) => {
      const origin = new URL(route.request().url()).origin
      if (origin === share || origin === content) return route.continue()
      outside++
      return route.abort()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    async function checkResponse(response, status) {
      assert.equal(response.status(), status)
      const peer = await response.serverAddr()
      assert.equal(peer?.ipAddress, '127.0.0.1')
      assert.equal(peer?.port, edge.port)
      const headers = await response.allHeaders()
      assert.equal(headers['cache-control'], 'no-store')
      assert.equal(headers['set-cookie'], undefined)
      assert.equal(headers['x-content-type-options'], 'nosniff')
    }
    await run({
      async artifact(url, path) {
        assert.equal(new URL(url).origin, share)
        const [frameResponse, wrapper] = await Promise.all([
          page.waitForResponse((r) => r.url() === content + path),
          page.goto(url)
        ])
        await checkResponse(wrapper, 200)
        await checkResponse(frameResponse, 200)
        const headers = await frameResponse.request().allHeaders()
        for (const field of ['cookie', 'authorization', 'referer'])
          assert.equal(headers[field], undefined)
        const frame = page.frame({ url: content + path })
        assert.ok(frame)
        assert.equal(await frame.locator('p').innerText(), 'changed')
        assert.equal(await frame.evaluate(() => self.origin), 'null')
        assert.equal(await page.locator('p').count(), 0)
        assert.equal(await page.locator('iframe').getAttribute('sandbox'), 'allow-scripts')
      },
      async download(url, archivePath) {
        assert.equal(new URL(url).origin, content)
        const [download] = await Promise.all([
          page.waitForEvent('download'),
          page.evaluate((href) => {
            const link = document.createElement('a')
            link.href = href
            document.body.append(link)
            link.click()
            link.remove()
          }, url)
        ])
        assert.equal(download.suggestedFilename(), 'package.tar.gz')
        assert.equal(await download.failure(), null)
        assert.ok((await readFile(await download.path())).equals(await readFile(archivePath)))
        await download.delete()
      },
      async revoked(url) {
        assert.ok([share, content].includes(new URL(url).origin))
        await checkResponse(await page.goto(url), 404)
      }
    })
    assert.equal(outside, 0)
    console.log(
      'OK: Caddy TLS / Chromium isolated artifact frame / three byte-identical package downloads / revoked links denied / no outside browser requests'
    )
  } finally {
    await browser.close()
  }
}
