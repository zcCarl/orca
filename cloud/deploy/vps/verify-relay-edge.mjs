import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { createServer, connect } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'

const local = '127.0.0.1'
const host = 'relay.p0.test'
const loginHost = 'cloud.p0.test'
const sharingHosts = ['share.p0.test', 'usercontent.test']
const sites = [host, loginHost, ...sharingHosts]
const loginPaths = new Map([
  ['/v1/desktop/auth/authorize', 'authorize'],
  ['/v1/web/approve', 'approve'],
  ['/v1/server-sign-in/requests', 'request'],
  ['/v1/server-sign-in/requests/poll', 'poll'],
  ['/v1/desktop/auth/session', 'session'],
  ['/v1/desktop/auth/refresh', 'refresh'],
  ['/v1/desktop/auth/relay-token', 'mint'],
  ['/v1/desktop/auth/logout', 'logout']
])
let active

export function consoleEdge() {
  if (!process.env.PRIVATE_TEST_CADDY) return null
  assert(active)
  return { host: loginHost, port: active.port, ca: active.ca }
}

export function sharingEdge() {
  if (!process.env.PRIVATE_TEST_CADDY) return null
  assert(active)
  return { hosts: sharingHosts, port: active.port, ca: active.ca }
}

export function relaySocket(url, options = {}) {
  if (!active) return new WebSocket(url, options)
  const target = new URL(url)
  assert.equal(target.origin, active.wsUrl)
  target.protocol = 'wss:'
  const socket = new WebSocket(target, {
    ...options,
    ca: active.ca,
    servername: host,
    followRedirects: false,
    headers: { ...options.headers, host }
  })
  const counts = active.counts
  socket.once('open', () => {
    const path = target.pathname
    if (path === '/v1/host/control') counts.control++
    else if (path.startsWith('/v1/host/data/')) counts.data++
    else if (path.startsWith('/v1/connect/')) counts.phone++
  })
  return socket
}

export function relayFetch(url, init) {
  if (!active) return fetch(url, init)
  const target = new URL(url)
  assert.equal(target.origin, active.endpoint)
  const statusCheck = target.pathname === '/v1/admin/runtime-status'
  if (!statusCheck) assert.equal(target.pathname, '/v1/assign')
  assert.equal(init.method, statusCheck ? 'GET' : 'POST')
  const { counts } = active
  return edgeRequest(host, target, init).then((response) => {
    if (statusCheck && response.status === 404) counts.adminExcluded++
    if (!statusCheck) counts.assign++
    return response
  })
}

export async function loginFetch(url, init = {}) {
  if (!active) return fetch(url, init)
  const target = new URL(url)
  assert.equal(target.origin, active.apiOrigin)
  assert(
    /^\/v1\/(?:web|desktop|server-sign-in)\//.test(target.pathname) ||
      target.pathname === '/console/ticket'
  )
  const response = await edgeRequest(loginHost, target, init)
  const action = loginPaths.get(target.pathname)
  if (action && (response.ok || (action === 'authorize' && response.status === 303)))
    active.login[action]++
  if (init.redirect === 'error' && response.status >= 300 && response.status < 400)
    throw new Error('Unexpected login redirect')
  return response
}

function edgeRequest(site, target, init) {
  const { ca, port } = active
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: local,
        port,
        path: target.pathname + target.search,
        method: init.method ?? 'GET',
        servername: site,
        ca,
        agent: false,
        signal: init.signal ?? AbortSignal.timeout(7000),
        headers: { ...Object.fromEntries(new Headers(init.headers)), host: site }
      },
      (res) => {
        const chunks = []
        res.on('error', reject)
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          try {
            const headers = new Headers()
            for (let i = 0; i < res.rawHeaders.length; i += 2)
              headers.append(res.rawHeaders[i], res.rawHeaders[i + 1])
            const noBody = [204, 205, 304].includes(res.statusCode) || init.method === 'HEAD'
            resolve(
              new Response(noBody ? null : Buffer.concat(chunks), {
                status: res.statusCode,
                headers
              })
            )
          } catch (error) {
            reject(error)
          }
        })
      }
    )
    req.on('error', reject)
    req.end(init.body)
  })
}

export async function createRelayEdge(dir, cleanups, apiOrigin) {
  const binary = process.env.PRIVATE_TEST_CADDY
  if (!binary) return (relay) => relay
  assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
  assert(!active)
  const api = new URL(apiOrigin)
  assert.equal(api.hostname, local)
  assert.equal(api.protocol, 'http:')
  assert(api.port)
  const env = {
    SystemRoot: process.env.SystemRoot,
    ORCA_BACKGROUND_LAUNCH: '1',
    PRIVATE_DOMAIN: 'p0.test',
    CONTENT_DOMAIN: 'usercontent.test',
    APPDATA: dir,
    LOCALAPPDATA: dir,
    HOME: dir,
    XDG_DATA_HOME: dir,
    XDG_CONFIG_HOME: dir
  }
  const options = { cwd: dir, env, windowsHide: true }
  const file = fileURLToPath(new URL('./Caddyfile', import.meta.url))
  const config = JSON.parse(
    execFileSync(binary, ['adapt', '--config', file, '--adapter', 'caddyfile'], {
      ...options,
      timeout: 15000,
      encoding: 'utf8'
    })
  )
  const certificate = join(dir, 'relay-edge.pem'),
    key = join(dir, 'relay-edge.key')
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
      `/CN=${host}`,
      '-addext',
      `subjectAltName=${sites.map((site) => 'DNS:' + site).join(',')}`,
      '-keyout',
      key,
      '-out',
      certificate
    ],
    { cwd: dir, windowsHide: true, timeout: 15000, stdio: 'pipe' }
  )
  const ca = readFileSync(certificate)
  const servers = Object.values(config.apps.http.servers)
  assert.equal(servers.length, 1)
  const [edge] = servers
  edge.routes = edge.routes.filter((route) =>
    route.match?.some((match) => sites.some((site) => match.host?.includes(site)))
  )
  assert.equal(edge.routes.length, sites.length)
  let upstream
  const streams = new Set()
  // Keep the same Caddy listener when the next Relay child receives a new ephemeral port.
  const backend = createServer((client) => {
    if (!upstream) return client.destroy()
    const server = connect(upstream, local)
    for (const [a, b] of [
      [server, client],
      [client, server]
    ]) {
      streams.add(a)
      a.on('error', () => a.destroy())
      a.once('close', () => {
        streams.delete(a)
        b.destroy()
      })
      a.pipe(b)
    }
  })
  backend.listen(0, local)
  await once(backend, 'listening')
  cleanups.push(async () => {
    for (const stream of streams) stream.destroy()
    await new Promise((done) => backend.close(done))
  })
  const mapped = new Set()
  function retarget(value) {
    if (!value || typeof value !== 'object') return
    if (value.root === '/srv/console')
      value.root = fileURLToPath(new URL('../../apps/private-console/dist', import.meta.url))
    if (value.handler === 'reverse_proxy')
      for (const dest of value.upstreams) {
        mapped.add(dest.dial)
        if (dest.dial === 'api:8080') dest.dial = api.host
        else {
          assert.equal(dest.dial, 'relay:8080')
          dest.dial = `${local}:${backend.address().port}`
        }
      }
    for (const sub of Object.values(value)) retarget(sub)
  }
  retarget(edge.routes)
  assert.deepEqual(mapped, new Set(['relay:8080', 'api:8080']))
  const reservation = createServer()
  reservation.listen(0, local)
  await once(reservation, 'listening')
  const port = reservation.address().port
  await new Promise((done) => reservation.close(done))
  edge.listen = [`${local}:${port}`]
  edge.automatic_https = { disable: true }
  edge.protocols = ['h1', 'h2']
  edge.tls_connection_policies = [{}]
  config.apps.tls = { certificates: { load_files: [{ certificate, key }] } }
  config.admin = { disabled: true }
  const path = join(dir, 'relay-edge.json')
  writeFileSync(path, JSON.stringify(config), { flag: 'wx' })
  const child = spawn(binary, ['run', '--config', path], {
    ...options,
    stdio: ['ignore', 'ignore', 'inherit']
  })
  const closed = once(child, 'close')
  cleanups.push(async () => {
    active = undefined
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  })
  const counts = { assign: 0, adminExcluded: 0, control: 0, data: 0, phone: 0, relays: 0 }
  const endpoint = `http://${local}:${port}`,
    wsUrl = `ws://${local}:${port}`
  const login = Object.fromEntries(Array.from(loginPaths.values(), (action) => [action, 0]))
  active = { endpoint, wsUrl, ca, counts, port, apiOrigin, login }
  return async (relay) => {
    const target = new URL(relay.endpoint)
    assert.equal(target.hostname, local)
    for (const stream of streams) stream.destroy()
    upstream = Number(target.port)
    for (let i = 0; i < 100; i++) {
      try {
        const status = await new Promise((resolve, reject) => {
          const req = request(
            {
              host: local,
              port,
              ca,
              servername: host,
              headers: { host },
              path: '/health',
              agent: false,
              signal: AbortSignal.timeout(3000)
            },
            (res) => {
              res.resume()
              resolve(res.statusCode)
            }
          )
          req.on('error', reject)
          req.end()
        })
        assert.equal(status, 200)
        break
      } catch (error) {
        if (error.code !== 'ECONNREFUSED' || child.exitCode !== null || i === 99) throw error
        await delay(50)
      }
    }
    counts.relays++
    return { ...relay, endpoint, wsUrl }
  }
}

export function verifyRelayEdge() {
  if (!process.env.PRIVATE_TEST_CADDY) return
  const counts = active.counts
  for (const [action, count] of Object.entries(active.login))
    assert(count > 0, `No successful Caddy login request: ${action}`)
  console.log('OK: Caddy HTTPS login and device approval', JSON.stringify(active.login))
  assert.equal(counts.relays, 3)
  for (const key of ['assign', 'adminExcluded', 'control', 'data', 'phone'])
    assert(counts[key] >= 2, `Missing Relay edge traffic: ${key}`)
  console.log('OK: one Caddy TLS listener across real Relay restarts', JSON.stringify(counts))
}
