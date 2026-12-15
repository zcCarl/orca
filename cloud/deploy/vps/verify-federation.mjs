import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createServer as secureServer, getCACertificates, setDefaultCACertificates } from 'node:tls'
import { privateApi } from '../../apps/private-api/dist/app.js'
import { digest, id, otp } from '../../apps/private-api/dist/core.js'
import { openService } from '../../apps/private-api/dist/service.js'
import { bootstrap, flushMail } from '../../apps/private-api/dist/web.js'
import { initialize } from './init.mjs'
import { isolatedPostgres } from './isolated-postgres.mjs'
import { checkNetworkAudit, finishNetworkAudit } from './verify-network-guard.mjs'

if (
  process.env.ORCA_BACKGROUND_LAUNCH !== '1' ||
  process.env.NODE_ENV === 'production' ||
  [
    'SMTP_URL',
    'SMTP_FROM',
    'DATABASE_URL',
    'PRIVATE_OBJECTS',
    'PRIVATE_RELEASES',
    'PRIVATE_PUSH_ENABLED',
    'NODE_TLS_REJECT_UNAUTHORIZED'
  ].some((k) => process.env[k])
) {
  throw new Error('Use a clean standalone background test process')
}
const loop = '127.0.0.1',
  email = 'member@example.test',
  domain = 'example.test'
const dir = mkdtempSync(join(tmpdir(), 'orca-federation-')),
  root = join(dir, 'instance'),
  apiDir = join(root, 'api')
const cleanup = [],
  trust = getCACertificates('default')
async function listen(server) {
  const clients = new Set()
  server.on('connection', (socket) => {
    clients.add(socket)
    socket.on('close', () => clients.delete(socket))
  })
  server.listen(0, loop)
  await once(server, 'listening')
  cleanup.push(async () => {
    for (const socket of clients) {
      socket.destroy()
    }
    await new Promise((done) => server.close(done))
  })
  return server.address().port
}
async function mailbox(tls) {
  let attempts = 0
  const deliveries = []
  const port = await listen(
    secureServer(tls, (socket) => {
      socket.setTimeout(10000, () => socket.destroy())
      socket.on('error', () => socket.destroy())
      socket.setEncoding('ascii')
      const reply = (line) => socket.write(`${line}\r\n`)
      let buffer = '',
        data = false,
        message = ''
      socket.on('data', (chunk) => {
        buffer += chunk
        while (buffer.includes('\r\n')) {
          const end = buffer.indexOf('\r\n'),
            line = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          if (data) {
            if (line !== '.') {
              message += `${line}\r\n`
              continue
            }
            data = false
            attempts++
            if (attempts === 1) {
              reply('451 Temporary test deferral')
              continue
            }
            const [headers, body] = message.split('\r\n\r\n')
            const text = /Content-Transfer-Encoding: base64/i.test(headers)
              ? Buffer.from(body, 'base64').toString()
              : body.replaceAll('=\r\n', '').replaceAll('=3D', '=')
            deliveries.push(text.match(/#invitation=([\w-]{32})/)?.[1])
            reply('250 Accepted')
          } else if (line.startsWith('EHLO ')) {
            reply('250 local.test')
          } else if (line === 'MAIL FROM:<sender@example.test>' || line === `RCPT TO:<${email}>`) {
            reply('250 OK')
          } else if (line === 'DATA') {
            data = true
            reply('354 Ready')
          } else if (line === 'QUIT') {
            socket.end('221 Bye\r\n')
          } else {
            reply('550 Not a test recipient')
          }
        }
      })
      reply('220 local.test ESMTP')
    })
  )
  process.env.SMTP_URL = `smtps://${loop}:${port}`
  process.env.SMTP_FROM = 'sender@example.test'
  return deliveries
}
async function provider(tls) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const kid = id(),
    secret = id(),
    clientId = id(),
    pending = new Map()
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const port = await listen(
    createServer(tls, async (req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/jwks' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            keys: [{ ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' }]
          })
        )
        return
      }
      if (req.url !== '/token' || req.method !== 'POST') {
        res.writeHead(404).end()
        return
      }
      let body = ''
      for await (const part of req) {
        body += part
      }
      const p = new URLSearchParams(body),
        row = pending.get(p.get('code'))
      if (
        !row ||
        p.get('client_id') !== clientId ||
        p.get('client_secret') !== secret ||
        p.get('grant_type') !== 'authorization_code' ||
        p.get('redirect_uri') !== row.redirect ||
        digest(p.get('code_verifier') ?? '') !== row.challenge
      ) {
        res.writeHead(400).end()
        return
      }
      pending.delete(p.get('code'))
      const now = Math.floor(Date.now() / 1000)
      const claims = {
        iss: issuer,
        sub: 'test-member',
        aud: clientId,
        nonce: row.nonce,
        email,
        email_verified: true,
        iat: now,
        exp: now + 120,
        ...row.override
      }
      const input = `${encode({ kid, alg: 'ES256' })}.${encode(claims)}`
      const signature = sign('sha256', Buffer.from(input), {
        key: privateKey,
        dsaEncoding: 'ieee-p1363'
      }).toString('base64url')
      res.end(JSON.stringify({ id_token: `${input}.${signature}` }))
    })
  )
  const issuer = `https://${loop}:${port}`
  return {
    config: {
      issuer,
      domain,
      clientId,
      secret,
      authorization: `${issuer}/authorize`,
      token: `${issuer}/token`,
      jwks: `${issuer}/jwks`
    },
    pending
  }
}
let service, app
function browser() {
  const jar = new Map()
  return async (path, body, status = 200) => {
    const headers = {
      origin: service.issuer,
      cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
      'content-type': 'application/json'
    }
    const response = await app.request(`${service.issuer}/v1/web/${path}`, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined
    })
    assert.equal(response.status, status, path.split('?')[0])
    for (const cookie of response.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0].split('=')
      if (value) {
        jar.set(name, value)
      } else {
        jar.delete(name)
      }
    }
    return status === 303 ? response.headers.get('location') : response.json()
  }
}
async function run() {
  const crt = join(dir, 'local.pem'),
    key = join(dir, 'local.key')
  execFileSync(
    process.env.OPENSSL_BIN || 'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=local.test',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      crt
    ],
    { windowsHide: true, cwd: dir, timeout: 15000, stdio: 'pipe' }
  )
  const tls = { cert: readFileSync(crt, 'utf8'), key: readFileSync(key) }
  setDefaultCACertificates([tls.cert])
  const deliveries = await mailbox(tls),
    { config, pending } = await provider(tls)
  const pg = await isolatedPostgres(dir, cleanup)
  initialize(root, 'build.test', 'uploads.test', process.env.OPENSSL_BIN)
  service = await openService(apiDir, pg?.api)
  app = privateApi(service)
  const owner = browser(),
    member = browser()
  const token = (await bootstrap(service, 'owner@example.test')).split('#invitation=')[1]
  const { secret } = await owner('invitation', { token })
  await owner('accept', { token, password: id(), otp: otp(secret, Math.floor(Date.now() / 30000)) })
  const { orgId } = await owner('teams', { name: 'Local federation' })
  const { url } = await owner(`orgs/${orgId}/invites`, { email, role: 'member' })
  const invitation = url.split('#invitation=')[1]
  await assert.rejects(flushMail(service), (err) => err.responseCode === 451)
  const [row] = await service.db.query('SELECT payload,available,attempts FROM mail_queue')
  assert.equal(Number(row.attempts), 1)
  assert(
    Number(row.available) > Date.now() &&
      !row.payload.includes(email) &&
      !row.payload.includes(invitation)
  )
  await flushMail(service)
  assert.equal(deliveries.length, 0)
  await service.db.query('UPDATE mail_queue SET available=0')
  await service.db.close()
  service = undefined
  writeFileSync(join(apiDir, 'sso.json'), JSON.stringify([{ ...config, orgId }]), {
    flag: 'wx',
    mode: 0o600
  })
  service = await openService(apiDir, pg?.api)
  app = privateApi(service)
  await Promise.all([flushMail(service), flushMail(service)])
  assert(deliveries.length === 1 && deliveries[0] === invitation)
  await member('accept', { token: deliveries[0], password: id() })
  const { uid } = await member('me')
  assert(uid)
  await browser()('reset', { email })
  await flushMail(service)
  assert(deliveries.length === 2 && deliveries[1] && deliveries[1] !== invitation)
  const user = browser(),
    password = id()
  await user('accept', { token: deliveries[1], password })
  await member('me', null, 401)
  await browser()('invitation', { token: deliveries[1] }, 410)
  assert.deepEqual(await service.db.query('SELECT mid FROM mail_queue'), [])
  console.log(
    'OK: loopback SMTPS / 451 deferred / encrypted queue reopened / concurrent claim / invite and reset / old login revoked'
  )
  await user('logout', {})
  await user('login', { email, password })
  async function flow(client, link, status, override = {}) {
    const start = await client(`sso/start?domain=${domain}${link ? '&link=yes' : ''}`, null, 303)
    const url = new URL(start),
      p = url.searchParams
    assert.equal(url.origin, config.issuer)
    assert.equal(p.get('code_challenge_method'), 'S256')
    assert.equal(p.get('redirect_uri'), `${service.issuer}/v1/web/sso/callback`)
    const code = id()
    pending.set(code, {
      redirect: p.get('redirect_uri'),
      challenge: p.get('code_challenge'),
      nonce: p.get('nonce'),
      override
    })
    const location = await client(`sso/callback?state=${p.get('state')}&code=${code}`, null, status)
    assert(!pending.has(code))
    if (status === 303) {
      assert.equal(location, '/console')
      assert((await client('me')).uid === uid)
    }
  }
  await flow(browser(), false, 403)
  await flow(owner, true, 403, { email: 'owner@example.test' })
  await flow(user, true, 303)
  await user('logout', {})
  await flow(user, false, 303)
  assert.equal((await user('me')).sso.linked, true)
  await user('sso/unlink', {})
  await flow(browser(), false, 403)
  await flow(user, true, 303)
  await owner(`orgs/${orgId}/members/remove`, { userId: uid })
  await flow(browser(), false, 403)
  assert.deepEqual(await service.db.query('SELECT uid FROM sso_bindings'), [])
  console.log(
    'OK: synthetic OIDC / loopback HTTPS token and JWKS / S256 / admin excluded / member link and login / unlink and team removal'
  )
}
try {
  await run()
} finally {
  await service?.db.close()
  for (const close of cleanup.toReversed()) {
    await close()
  }
  delete process.env.SMTP_URL
  delete process.env.SMTP_FROM
  setDefaultCACertificates(trust)
  const target = realpathSync(dir)
  assert(
    dirname(target) === realpathSync(tmpdir()) &&
      basename(target) === basename(dir) &&
      basename(target).startsWith('orca-federation-')
  )
  await rm(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
  const report = finishNetworkAudit()
  console.log('Federation TCP and Undici counts:', JSON.stringify(report))
  checkNetworkAudit(report)
}
