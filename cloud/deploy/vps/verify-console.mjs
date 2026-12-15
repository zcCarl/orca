import { chromium } from 'playwright'
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:https'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { initialize } from './init.mjs'
import { openService } from '../../apps/private-api/dist/service.js'
import { bootstrap } from '../../apps/private-api/dist/web.js'
import { privateApi } from '../../apps/private-api/dist/app.js'
import { createSession } from '../../apps/private-api/dist/sessions.js'
import { otp, id, digest } from '../../apps/private-api/dist/core.js'

if (
  process.env.ORCA_BACKGROUND_LAUNCH !== '1' ||
  process.env.NODE_ENV === 'production' ||
  process.env.SMTP_URL ||
  process.env.DATABASE_URL
)
  throw new Error('Use background launch and an isolated environment')
const { getRequestListener } = createRequire(
  new URL('../../apps/private-api/package.json', import.meta.url)
)('@hono/node-server')
const dir = mkdtempSync(join(tmpdir(), 'private-console-')),
  root = join(dir, 'instance')
let service, server, browser
try {
  initialize(root, 'console.test', 'content.test', process.env.OPENSSL_BIN)
  const apiDir = join(root, 'api')
  service = await openService(apiDir)
  const app = privateApi(service)
  const listener = getRequestListener(app.fetch)
  const types = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', html: 'text/html' }
  server = createServer(
    { cert: readFileSync(join(apiDir, 'api.pem')), key: readFileSync(join(apiDir, 'api.key')) },
    (req, res) => {
      const path = req.url.split('?')[0]
      if (path.startsWith('/v1/') || path === '/console/ticket') return listener(req, res)
      const file = ['/console', '/device'].includes(path) ? '/index.html' : path
      if (file !== '/index.html' && !/^\/assets\/[\w-]+\.(js|css|woff2)$/.test(file)) {
        res.writeHead(404).end()
        return
      }
      res.setHeader('Content-Type', types[file.split('.').pop()] + '; charset=utf-8')
      res.setHeader(
        'Content-Security-Policy',
        `default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; img-src 'self' data:`
      )
      res.end(readFileSync(new URL('../../apps/private-console/dist' + file, import.meta.url)))
    }
  ).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `https://127.0.0.1:${server.address().port}`
  service.issuer = origin
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PRIVATE_TEST_CHROME || undefined,
    args: [
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--no-first-run'
    ]
  })
  let external = 0
  async function open(width, height) {
    const context = await browser.newContext({
      viewport: { width, height },
      ignoreHTTPSErrors: true,
      locale: 'zh-CN',
      serviceWorkers: 'block'
    })
    await context.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === origin) return route.continue()
      external++
      return route.abort()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    page.on('pageerror', (err) => console.log('page error', err.name))
    return page
  }
  async function shot(page, name) {
    const cdp = await page.context().newCDPSession(page)
    const result = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await cdp.detach()
    assert(Buffer.from(result.data, 'base64').length > 5000)
    if (process.env.PRIVATE_TEST_SHOTS) {
      const { writeFileSync } = await import('node:fs')
      writeFileSync(
        join(process.env.PRIVATE_TEST_SHOTS, name + '.png'),
        Buffer.from(result.data, 'base64'),
        { flag: 'wx' }
      )
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  const admin = await open(1280, 860)
  const button = (page, name) => page.getByRole('button', { name, exact: true }).click()
  await admin.goto(await bootstrap(service, 'owner@example.test'))
  const secret = await admin.locator('code').textContent()
  await admin.locator('input[name=password]').fill(id())
  await admin.locator('input[name=otp]').fill(otp(secret, Math.floor(Date.now() / 30000)))
  await button(admin, '设置并登录')
  await button(admin, '新建团队')
  await admin.locator('input[name=name]').fill('本地验收团队')
  await button(admin, '创建团队')
  await admin.getByText('owner@example.test（我）', { exact: false }).first().waitFor()
  await admin.getByText('项目身份 · OIDC').waitFor()
  await admin.locator('[aria-busy="false"] input[name=email]').fill('member@example.test')
  const [created] = await Promise.all([
    admin.waitForResponse((response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/invites')
    ),
    button(admin, '生成邀请')
  ])
  assert.equal(created.status(), 200)
  const invitation = await admin.locator('code').textContent()
  const mobile = await open(390, 844)
  await mobile.goto(invitation)
  await mobile.locator('input[name=password]').fill(id())
  await button(mobile, '设置并登录')
  await button(mobile, '本地验收团队')
  await mobile.getByText('owner@example.test', { exact: false }).first().waitFor()
  const [{ uid, oid }] = await service.db.query(
    'SELECT uid,oid FROM accounts CROSS JOIN teams WHERE email=?',
    ['owner@example.test']
  )
  await createSession(service, service.db, uid, id(), 'Demo workstation', oid)
  await admin.reload()
  await button(admin, '本地验收团队')
  await admin.getByText('member@example.test', { exact: false }).first().waitFor()
  await admin.getByText('项目身份 · OIDC').waitFor()
  await shot(admin, 'team')
  const grantForm = admin.locator('form').filter({ has: admin.locator('select[name=sessionId]') })
  const target = grantForm.locator('select:not([name])')
  async function approve(serviceId) {
    const device = grantForm.locator('select[name=sessionId]')
    await device.selectOption({ index: 1 })
    assert.match(await device.locator('option:checked').innerText(), /Demo workstation/)
    if (serviceId) {
      await target.selectOption('service')
      const input = grantForm.locator('[name=serviceId]')
      assert.equal(await input.evaluate((el) => el.validity.valueMissing), true)
      await input.fill(serviceId)
    } else {
      assert.equal(await target.inputValue(), 'aws')
      assert.equal(await grantForm.locator('[name=serviceId]').count(), 0)
    }
    await grantForm.locator('[name=projectId]').fill('local-demo')
    await grantForm.locator('[name=principalId]').fill('example-host')
    await grantForm.getByRole('checkbox').check()
    await button(admin, '批准项目身份')
    await admin
      .locator('.line')
      .getByText(serviceId ? `自建服务 · ${serviceId}` : 'AWS STS', { exact: true })
      .waitFor()
    assert.equal(await admin.getByRole('button', { name: '撤销授权', exact: true }).count(), 1)
  }
  await approve('build-reports')
  for (const [width, height] of [
    [390, 844],
    [1280, 860]
  ]) {
    await admin.setViewportSize({ width, height })
    await grantForm.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await shot(admin, 'project-' + width)
  }
  await approve()
  await approve('release-reports')
  await button(admin, '撤销授权')
  await button(admin, '确认撤销授权')
  await admin.getByText('自建服务 · release-reports').waitFor({ state: 'hidden' })
  assert.deepEqual(await service.db.query('SELECT gid FROM project_targets'), [])
  assert.deepEqual(await service.db.query('SELECT gid FROM project_grants'), [])
  console.log('OK: project grant / service to AWS to another service / revoke / no orphan targets')
  await button(admin, '我的分享')
  await admin.getByText('还没有发布过 Skill 或 Bot。').waitFor()
  const pkg = id()
  await service.db.query(
    'INSERT INTO packages(package,uid,pid,org,kind,name,current_version,created) VALUES(?,?,?,?,?,?,?,?)',
    [pkg, uid, id(), oid, 'skill', 'release-notes', 'v2', Date.now()]
  )
  for (const [version, digit] of [
    ['v1', '1'],
    ['v2', '2']
  ]) {
    await service.db.query(
      'INSERT INTO versions(package,version,hash,bytes,metadata,created) VALUES(?,?,?,?,?,?)',
      [
        pkg,
        version,
        digit.repeat(64),
        100,
        JSON.stringify({ packageId: pkg, versionId: version }),
        Date.now()
      ]
    )
  }
  await button(admin, '本地验收团队')
  await button(admin, '我的分享')
  await admin.getByText('Skill · release-notes').waitFor()
  await admin.locator('summary').filter({ hasText: '创建独立链接' }).click()
  const createForm = admin.locator('form').filter({ has: admin.locator('select[name=pin]') })
  await createForm.locator('select:not([name])').selectOption('team')
  await createForm.locator('select[name=pin]').selectOption('v1')
  await button(admin, '创建独立链接')
  await admin.getByText('当前团队', { exact: false }).first().waitFor()
  await admin.getByText('调整权限、版本与有效期').click()
  const editForm = admin.locator('details[open] form')
  assert.equal(await editForm.locator('select[name=pin]').inputValue(), 'v1')
  await editForm.locator('select[name=pin]').selectOption('v2')
  await shot(admin, 'sharing')
  await button(admin, '保存权限和有效期')
  await admin.locator('details[open] form').waitFor({ state: 'hidden' })
  const [link] = await service.db.query('SELECT audience,pin FROM shares WHERE package=?', [pkg])
  assert.equal(link.audience, 'team')
  assert.equal(link.pin, 'v2')
  await button(admin, '撤销链接')
  await button(admin, '确认撤销链接')
  await admin.getByText('调整权限、版本与有效期').waitFor({ state: 'hidden' })
  console.log('OK: console seeded package / team link / two versions / revocation')
  const verifier = randomBytes(32).toString('base64url')
  const req = await app.request('/v1/server-sign-in/requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      clientId: 'orca-server',
      localProfileId: id(),
      nonce: id(),
      state: id(),
      scope: 'openid profile',
      machineLabel: 'Test Linux',
      machinePlatform: 'linux',
      codeChallengeMethod: 'S256',
      codeChallenge: digest(verifier)
    })
  })
  const { verificationUrl, userCode, requestId, claimToken } = await req.json()
  await mobile.goto(verificationUrl)
  await mobile.getByText(userCode).waitFor()
  await button(mobile, '确认登录')
  await mobile.getByText('已批准登录').waitFor()
  await shot(mobile, 'authorized')
  const polled = await app.request('/v1/server-sign-in/requests/poll', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId, claimToken })
  })
  assert.equal((await polled.json()).status, 'approved')
  const feedback = await app.request('/v1/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      feedback: '移动网络重连测试',
      submissionType: 'feedback',
      appVersion: '1.0',
      platform: 'mobile-android',
      osRelease: '15',
      arch: 'arm64'
    })
  })
  assert.equal(feedback.status, 200)
  await button(admin, '反馈与诊断')
  await button(admin, '查看工单')
  await admin.getByText('移动网络重连测试').waitFor()
  await shot(admin, 'support')
  await button(admin, '标记已解决')
  await button(admin, '删除工单')
  await button(admin, '确认删除工单')
  await admin.getByText('暂无待查看的工单。').waitFor()
  await button(admin, '实例管理')
  await admin.getByText('最近 100 条审计记录').waitFor()
  const memberRow = admin.locator('.line').filter({ hasText: 'member@example.test' })
  const allowLark = async () => {
    await button(memberRow, '允许飞书')
    await button(memberRow, '确认允许飞书')
    await memberRow.getByRole('button', { name: '撤销飞书权限', exact: true }).waitFor()
  }
  await allowLark()
  await shot(admin, 'lark-admin')
  await admin.setViewportSize({ width: 390, height: 844 })
  await shot(admin, 'lark-narrow')
  await button(memberRow, '撤销飞书权限')
  await button(memberRow, '确认撤销飞书权限')
  await allowLark()
  await admin.setViewportSize({ width: 1280, height: 860 })
  await button(admin, '停用')
  await button(admin, '确认停用')
  await admin.getByRole('button', { name: '启用' }).waitFor()
  assert.equal(await memberRow.getByRole('button', { name: /飞书/ }).count(), 0)
  await button(memberRow, '启用')
  await button(memberRow, '确认启用')
  await memberRow.getByRole('button', { name: '允许飞书', exact: true }).waitFor()
  console.log('OK: Lark web admin grant / revoke / disable / re-enable without grant')
  await mobile.goto(origin + '/console')
  await mobile.getByRole('button', { name: '登录', exact: true }).waitFor()
  assert.equal(external, 0)
  console.log(
    'OK: headless Chromium TLS + CDP 1280x860 and 390x844: MFA / team / invite / approval / support / disable / no external page requests'
  )
} finally {
  await browser?.close()
  if (server) {
    server.closeAllConnections()
    server.close()
  }
  await service?.db.close()
  const target = realpathSync(dir)
  if (dirname(target) !== realpathSync(tmpdir()) || basename(target) !== basename(dir) ||
    !basename(target).startsWith('private-console-')) {
    throw new Error('Unexpected test cleanup directory')
  }
  await rm(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
}
