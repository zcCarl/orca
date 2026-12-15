import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import { createRequire } from 'node:module'
import { tmpdir, homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { extract } from 'tar'
import { privateApi } from '../../apps/private-api/dist/app.js'
import { openService } from '../../apps/private-api/dist/service.js'
import { bootstrap } from '../../apps/private-api/dist/web.js'
import { otp, id } from '../../apps/private-api/dist/core.js'
import { initialize } from '../vps/init.mjs'
import { compileInstance } from '../vps/client.mjs'
import { isolatedPostgres } from '../vps/isolated-postgres.mjs'
import { launchApprovalBrowser } from '../vps/verify-edge-approval.mjs'
import { hostLauncher } from './verify-ssh-launch.mjs'
import { managedInstall } from './verify-managed-install.mjs'
import { phoneClient, serveRelay } from './verify-packaged-relay.mjs'
import { currentTarget } from '../../../config/scripts/orcad-distribution/prebuilds/server-build-target.mjs'
import { orcadNodeRuntimeExecutable } from '../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { NODE_RUNTIME_ASSETS } from '../../../src/shared/node-runtime/node-runtime-pin.ts'

assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
for (const name of [
  'PRIVATE_OBJECTS',
  'DATABASE_URL',
  'PRIVATE_RELEASES',
  'SMTP_URL',
  'PRIVATE_PUSH_ENABLED'
]) {
  assert.ok(!process.env[name])
}
const dist = fileURLToPath(new URL('../../dist/', import.meta.url))
const pub = join(dist, 'test-05-public')
const withRelay = process.argv.includes('--relay')
const latest = withRelay && !process.argv.includes('--legacy06')
const linux = currentTarget() === 'linux-x64-glibc'
const wsl = linux && process.argv.includes('--wsl')
if (wsl) {
  assert.ok(process.env.WSL_DISTRO_NAME)
}
const offline25 = process.argv.includes('--offline25')
if (offline25)
  assert.ok(latest && currentTarget() === 'win32-x64', 'Use --relay --offline25 on Windows x64')
const [file, expected] = linux
  ? [
      'linux-test-07/orca-server-linux-x64.tar.gz',
      '63c32a1ef964d0e465e2606bc8cedc7c8ec0b0837c7a1bffcaa9ed12c6975e6f'
    ]
  : offline25
    ? [
        'orcad-win32-x64-test-25.tgz',
        'cf30ab38b72e565ec0576657427e15514687df2faa97e34e62478a501c5a1505'
      ]
    : latest
      ? [
          'orcad-win32-x64-test-07.tgz',
          '06ca716a8c2dd1e929d23eaeb22ddfd0f15239cb3ce620cf447697e143547082'
        ]
      : withRelay
        ? [
            'orcad-win32-x64-test-06.tgz',
            'b335246c4a3e5ae28cd9630491f92b82f06654b04d6d24e928067696d4348f2a'
          ]
        : [
            'orcad-win32-x64-test-05.tgz',
            'e94979ece986d49f9c5d646f23025a1e0bfa17e09b14b15e690da8bca16ed427'
          ]
const archive = join(dist, file)
const pin = '78fb653623a0fe66abda070fd20ef39c5a319352afa44547a4841030c3fc4bab'
const instance = compileInstance(pub, pin, 'test.build.privateorca')
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
assert.equal(sha(archive), expected)
assert.ok(linux || currentTarget() === 'win32-x64')
assert.equal(instance.issuer, 'https://auth.build.test')

// Linux orcad deliberately refuses account writes to profiles under /tmp or /var/tmp.
const scratch = mkdtempSync(join(linux ? homedir() : tmpdir(), 'private-account-'))
function checkQr(offer) {
  const jar = process.env.PRIVATE_TEST_ZXING
  if (!jar) {
    return
  }
  assert.ok(offer.qr)
  const jdk = process.env.JAVA_HOME
  assert.ok(jdk)
  const opts = { windowsHide: true, stdio: 'pipe', cwd: scratch, timeout: 15000 }
  execFileSync(
    join(jdk, 'bin', linux ? 'javac' : 'javac.exe'),
    ['-cp', jar, '-d', scratch, join(import.meta.dirname, 'ReadPairingQr.java')],
    opts
  )
  const decoded = execFileSync(
    join(jdk, 'bin', linux ? 'java' : 'java.exe'),
    ['-Djava.awt.headless=true', '-cp', jar + delimiter + scratch, 'ReadPairingQr'],
    { ...opts, encoding: 'utf8', input: offer.qr }
  )
  assert.ok(
    decoded.trim() === createHash('sha256').update(offer.pairingUrl).digest('hex'),
    'Pairing QR mismatch'
  )
  console.log('OK: independent ZXing decode of the packaged CLI terminal QR')
}
const cleanups = []
const { getRequestListener } = createRequire(
  new URL('../../apps/private-api/package.json', import.meta.url)
)('@hono/node-server')
const openSsl = process.env.OPENSSL_BIN || 'openssl'
const ca = join(scratch, 'test.pem')
const key = join(scratch, 'test.key')
const audit = join(scratch, 'network')
const exe = NODE_RUNTIME_ASSETS[currentTarget()].executableSha256
let node = join(scratch, 'runtimes', `node-${exe}`, orcadNodeRuntimeExecutable(currentTarget()))
let installed
const preload = ['--import', new URL('./verify-account-routing.mjs', import.meta.url).href]

async function fixture() {
  const dir = join(scratch, 'fixture')
  initialize(dir, 'build.test', 'content.invalid', openSsl)
  const apiDir = join(dir, 'api')
  for (const f of ['instance.json', 'config.pub']) {
    copyFileSync(join(pub, f), join(apiDir, f))
  }
  const pg = await isolatedPostgres(scratch, cleanups)
  const service = await openService(apiDir, pg?.api)
  cleanups.push(() => service.db.close())
  assert.equal(service.namespace, instance.namespace)
  const app = privateApi(service)
  execFileSync(
    openSsl,
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=auth.build.test',
      '-addext',
      'subjectAltName=DNS:auth.build.test,DNS:relay.build.test',
      '-keyout',
      key,
      '-out',
      ca
    ],
    { stdio: 'pipe', cwd: scratch, windowsHide: true }
  )
  const counts = new Map()
  const listener = getRequestListener(app.fetch)
  const types = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', html: 'text/html' }
  const server = createServer({ key: readFileSync(key), cert: readFileSync(ca) }, (req, res) => {
    const path = req.url.split('?')[0]
    const file = ['/console', '/device'].includes(path) ? '/index.html' : path
    if (file === '/index.html' || /^\/assets\/[\w-]+\.(js|css|woff2)$/.test(file)) {
      res.setHeader('cache-control', 'no-store')
      res.setHeader('content-type', types[file.split('.').pop()])
      res.end(readFileSync(new URL(`../../apps/private-console/dist${file}`, import.meta.url)))
      return
    }
    res.on('finish', () => {
      const name = `${path} ${res.statusCode}`
      counts.set(name, (counts.get(name) ?? 0) + 1)
    })
    listener(req, res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanups.push(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  let cookie = ''
  async function web(route, body) {
    const res = await app.request(`${instance.issuer}/v1/web/${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { origin: instance.issuer, 'content-type': 'application/json', cookie },
      body: body ? JSON.stringify(body) : undefined
    })
    if (!res.ok) {
      throw new Error(`Fixture web ${route.split('?')[0]} ${res.status}`)
    }
    if (res.headers.has('set-cookie')) {
      cookie = res.headers.get('set-cookie').split(';')[0]
    }
    return res.json()
  }
  const email = 'owner@example.test'
  const link = new URL(await bootstrap(service, email))
  const token = new URLSearchParams(link.hash.slice(1)).get('invitation')
  const invite = await web('invitation', { token })
  const password = id(),
    enrolledAt = Math.floor(Date.now() / 30000)
  await web('accept', { token, password, otp: otp(invite.secret, enrolledAt) })
  const org = await web('teams', { name: 'Host fixture' })
  const second = await web('teams', { name: 'Other fixture' })
  const approval = await launchApprovalBrowser({
    issuer: instance.issuer,
    state: id(),
    email,
    password,
    enrolledAt,
    secret: invite.secret,
    cleanups,
    edge: { host: 'auth.build.test', port: server.address().port, ca: readFileSync(ca) }
  })
  async function approve(url, code, allow = true) {
    const target = new URL(url)
    assert.equal(target.origin, instance.issuer)
    assert.equal(target.pathname, '/device')
    const rid = target.searchParams.get('request')
    const info = await web(`request?id=${encodeURIComponent(rid)}`)
    assert.ok(
      info.remote && info.userCode === code && info.platform === (linux ? 'linux' : 'windows')
    )
    await approval.server({ verificationUrl: url, userCode: code }, allow)
  }
  const relay = withRelay
    ? await serveRelay({ dir, apiDir, service, pg, instance, key, ca, cleanups })
    : null
  return { port: server.address().port, approve, org, second, email, counts, web, relay }
}

async function runHost(home, api, body) {
  const data =
      installed && home.endsWith('/primary') ? installed.userDataDir : join(home, 'profile'),
    temp = join(home, 'tmp')
  mkdirSync(temp, { recursive: true })
  const env = {
    ...(linux ? { SHELL: '/bin/bash' } : {}),
    ...(wsl ? { ORCA_WSL_ORCAD_HOST: '1', WSL_DISTRO_NAME: process.env.WSL_DISTRO_NAME } : {}),
    SystemRoot: process.env.SystemRoot,
    PATH: process.env.PATH,
    PATHEXT: process.env.PATHEXT,
    ComSpec: process.env.ComSpec,
    WINDIR: process.env.WINDIR,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TMP: temp,
    TEMP: temp,
    TMPDIR: temp,
    XDG_DATA_HOME: home,
    XDG_CONFIG_HOME: home,
    ORCA_USER_DATA: data,
    ORCA_USER_DATA_PATH: data,
    ORCA_BACKGROUND_LAUNCH: '1',
    PRIVATE_TEST_NETWORK: audit,
    PRIVATE_TEST_CA: ca,
    PRIVATE_TEST_RELAY_PORT: api.relay ? String(api.relay.port) : undefined,
    PRIVATE_TEST_PORT: String(api.port)
  }
  const options = { env, windowsHide: true, cwd: scratch, stdio: ['ignore', 'pipe', 'pipe'] }
  const launch = (program, args, opts) =>
    hostLauncher(
      process.argv.includes('--ssh'),
      program,
      installed
        ? args.map((arg) => (arg.startsWith('orcad/') ? join(installed.slot, arg.slice(6)) : arg))
        : args,
      opts
    )
  const server = launch(
    node,
    [
      ...preload,
      'orcad/orcad-server.js',
      '--port',
      '0',
      '--bind',
      '127.0.0.1',
      '--refuse-public',
      '--no-pairing',
      '--json'
    ],
    options
  )
  const stopped = once(server, 'exit')
  server.stderr.on('data', (chunk) => {
    for (const [, state] of chunk.toString().matchAll(/\[orcad\] relay ([a-z-]+)/g)) {
      console.log('Relay state', state)
    }
  })
  const watchdog = setTimeout(() => server.kill(), 90000)
  try {
    let ready = false
    for await (const line of createInterface({ input: server.stdout })) {
      if (line.startsWith('{') && JSON.parse(line).type === 'orca_server_ready') {
        ready = true
        break
      }
    }
    assert.ok(ready, 'Host failed to start')
    async function cli(command, approval, denied = false, team = api.org) {
      const flags = command === 'login' ? ['--org', team.orgId] : []
      const child = launch(
        node,
        [...preload, 'orcad/out/cli/index.js', 'auth', command, ...flags, '--json'],
        {
          ...options,
          timeout: 40000
        }
      )
      const closed = once(child, 'close')
      let data = '',
        prompt = '',
        decision
      child.stdout.on('data', (chunk) => {
        data += chunk
      })
      child.stderr.on('data', (chunk) => {
        prompt += chunk
        if (!approval || decision) {
          return
        }
        const url = prompt.match(/https:\/\/auth\.build\.test\/device\?request=[\w-]+/)?.[0]
        const code = prompt.match(/\b[A-F0-9]{4}-[A-F0-9]{4}\b/)?.[0]
        if (url && code) {
          decision = approval(url, code).catch(() => {
            child.kill()
            return false
          })
          prompt = ''
        }
      })
      const [exit] = await closed
      if (decision && (await decision) === false) {
        throw new Error('Synthetic host verification failed')
      }
      let result
      try {
        result = JSON.parse(data)
      } catch {}
      if (denied) {
        assert.ok(
          decision && exit === 1 && result?.ok === false && result.error?.code === 'sign_in_failed',
          'Host did not report refused approval'
        )
        return
      }
      if (!result?.ok || ![0, 1].includes(exit)) {
        throw new Error(`Private CLI ${command} failed: ${result?.error?.code ?? exit}`)
      }
      if (approval) {
        assert.ok(decision, 'No browser verification prompt')
      }
      const status = result.result
      assert.equal(exit, command === 'status' && status.state !== 'signed-in' ? 1 : 0)
      console.log('Host auth', command, status.state, status.storage?.kind)
      return status
    }
    async function pair(...args) {
      const flags = args.length ? args : ['--mobile', '--relay', '--rotate']
      const child = launch(
        node,
        [...preload, 'orcad/out/cli/index.js', 'pair', ...flags, '--json'],
        { ...options, timeout: 30000 }
      )
      let raw = ''
      child.stdout.on('data', (part) => {
        raw += part
      })
      child.stderr.resume()
      const [exit] = await once(child, 'close')
      let result
      try {
        result = JSON.parse(raw)
      } catch {}
      if (args.length) {
        if (exit !== 0 || !result?.ok) {
          throw new Error(`Device management failed: ${result?.error?.code ?? exit}`)
        }
        return result.result
      }
      if (exit !== 0 || !result?.result?.available) {
        throw new Error(
          `Pair failed: ${
            result?.result?.relayFailure?.code ??
            result?.result?.reason ??
            result?.error?.code ??
            exit
          }`
        )
      }
      checkQr(result.result)
      return result.result.pairingUrl
    }
    await body(cli, pair)
  } finally {
    clearTimeout(watchdog)
    if (server.exitCode === null && server.signalCode === null) {
      if (server.stdin) {
        server.stdin.end('stop\n')
      } else {
        server.kill()
      }
    }
    await stopped
  }
}

async function verify() {
  await extract({ file: archive, cwd: scratch, strict: true, strip: linux ? 1 : 0 })
  assert.equal(sha(node), exe)
  if (process.argv.includes('--ssh')) {
    installed = await managedInstall(scratch, instance)
    if (process.argv.includes('--activate')) {
      return
    }
    node = installed.node
    assert.equal(sha(node), exe)
  }
  const api = await fixture()
  const phone = withRelay ? await phoneClient(scratch, instance, api.relay) : null
  const primary = join(scratch, 'primary'),
    other = join(scratch, 'other')
  const signedIn = (status, team = api.org) => {
    assert.equal(status.state, 'signed-in')
    assert.ok(status.email === api.email && status.orgId === team.orgId)
    assert.ok(status.storage.kind === 'host-key' || status.storage.kind === 'os-keychain')
  }
  await runHost(primary, api, async (cli, pair) => {
    const before = await cli('status')
    assert.equal(before.state, 'signed-out')
    assert.notEqual(before.storage.kind, 'refused')
    await cli('login', (url, code) => api.approve(url, code, false), true)
    assert.equal((await cli('status')).state, 'signed-out')
    assert.equal(api.counts.get('/v1/desktop/auth/session 200'), undefined)
    signedIn(await cli('login', api.approve))
    signedIn(await cli('status'))
    if (phone) {
      const retained = await phone.pair(await pair())
      const first = await phone.resume()
      const second = await phoneClient(scratch, instance, api.relay)
      const revoked = await second.pair(await pair())
      assert.ok(retained && revoked && retained !== revoked)
      const concurrent = await second.resume()
      const hasDevice = async (id) =>
        (await pair('devices')).devices.some(
          (device) => device.deviceId === id && device.scope === 'mobile'
        )
      assert.ok((await hasDevice(retained)) && (await hasDevice(revoked)))
      await pair('revoke', revoked)
      await Promise.race([
        concurrent.closed,
        delay(8000).then(() => {
          throw new Error('Device revoke did not close its socket')
        })
      ])
      assert.ok((await hasDevice(retained)) && !(await hasDevice(revoked)))
      await second.refused(4401)
      assert.ok((await first.link.sendRequest('host.platform', {})).ok)
      console.log(
        'OK: two simultaneous mobile connections / selective device revocation / other device still responds'
      )
      await api.relay.restart()
      await Promise.race([
        first.closed,
        delay(8000).then(() => {
          throw new Error('Relay restart did not close connection')
        })
      ])
      const next = await phone.resume()
      await second.refused(4401)
      next.link.close()
      console.log('OK: packaged host survived Relay restart, resumed without invitation')
    }
  })
  const devices = async () => (await api.web('me')).sessions.map((row) => row.sid)
  const first = await devices()
  assert.equal(first.length, 1)
  async function revokeOther() {
    const both = await devices()
    assert.equal(both.length, 2)
    const sid = both.find((value) => !first.includes(value))
    assert.ok(sid)
    await api.web('revoke', { sid })
    const remaining = await devices()
    assert.ok(remaining.length === 1 && remaining[0] === first[0])
  }
  await runHost(other, api, async (cli, pair) => {
    assert.equal((await cli('status')).state, 'signed-out')
    signedIn(await cli('login', api.approve, false, api.second), api.second)
    signedIn(await cli('status'), api.second)
    if (phone) {
      const otherPhone = await phoneClient(scratch, instance, api.relay)
      await otherPhone.pair(await pair())
      const active = await otherPhone.resume()
      await runHost(primary, api, async (owner) => {
        signedIn(await owner('status'))
        const survivor = await phone.resume()
        try {
          await revokeOther()
          await Promise.race([
            active.closed,
            delay(12000, null, { ref: false }).then(() => {
              throw new Error('Revoked host kept the mobile connection')
            })
          ])
          await otherPhone.refused(4404)
          assert.ok((await survivor.link.sendRequest('host.platform', {})).ok)
          console.log(
            'OK: simultaneous packaged hosts / web revocation closed only the selected host'
          )
        } finally {
          survivor.link.close()
          active.link.close()
        }
      })
    }
  })
  if (!phone) {
    await revokeOther()
  }
  await runHost(other, api, async (cli) => {
    const deadline = Date.now() + 35000
    let state = (await cli('status')).state
    while (state === 'signed-in' && Date.now() < deadline) {
      await delay(2500)
      state = (await cli('status')).state
    }
    assert.ok(
      ['signed-out', 'reconnect-required'].includes(state),
      'Revoked host still signed in after policy refresh'
    )
  })
  await runHost(primary, api, async (cli) => {
    signedIn(await cli('status'))
    const live = await phone?.resume()
    assert.equal((await cli('logout')).state, 'signed-out')
    if (live) {
      await Promise.race([
        live.closed,
        delay(8000).then(() => {
          throw new Error('Logout did not close connection')
        })
      ])
      await phone.refused(4404)
      console.log('OK: host restart, encrypted resume and logout closure')
    }
  })
  await runHost(primary, api, async (cli) =>
    assert.equal((await cli('status')).state, 'signed-out')
  )
  assert.equal((await devices()).length, 0)
  for (const route of [
    '/v1/server-sign-in/requests 201',
    '/v1/server-sign-in/requests/poll 200',
    '/v1/desktop/auth/session 200',
    '/v1/desktop/auth/logout 200'
  ]) {
    assert.ok(api.counts.get(route), route)
  }
  const events = readFileSync(audit, 'utf8').trim().split('\n')
  assert.ok(events.includes('private-api') && events.includes('tcp-local'))
  if (phone) {
    assert.ok(events.includes('private-relay'))
  }
  assert.ok(
    events.every((e) =>
      [
        'private-api',
        'private-relay',
        'tcp-local',
        'dns-local',
        'udp-local',
        'distribution-offline'
      ].includes(e)
    )
  )
  assert.equal(api.counts.get('/v1/desktop/auth/session 200'), 2)
  console.log(
    'OK: bundled host and CLI / denied once / two TLS approvals / two organizations / selective revocation / restart / logout / no unexpected targets'
  )
}

const failures = []
try {
  await verify()
} catch (error) {
  failures.push(error)
}
for (const cleanup of cleanups.toReversed()) {
  try {
    await cleanup()
  } catch (error) {
    failures.push(error)
  }
}
if (failures.length) {
  throw new AggregateError(failures, 'Synthetic host acceptance or cleanup failed')
}
rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
