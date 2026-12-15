import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { statSync, writeFileSync } from 'node:fs'
import { get } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

async function probe(endpoint, host, path, source) {
  const headers = {
    host,
    cookie: 'demo=1',
    authorization: 'Bearer synthetic',
    'x-private-source': '192.0.2.21',
    'x-forwarded-for': '192.0.2.22',
    forwarded: 'for=192.0.2.23',
    'x-real-ip': source
  }
  return new Promise((resolve, reject) => {
    const req = get({ ...endpoint, path, headers, agent: false }, (res) => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        data += chunk
      })
      res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode, data }))
    })
    req.on('error', reject)
    req.setTimeout(3000, () => req.destroy(new Error('shared edge timeout')))
  })
}

export async function verifySharedEdge({ binary, file, options, scratch, mapRoutes, listen }) {
  const env = {
    ...options.env,
    PRIVATE_SITE_SCHEME: 'http://',
    PRIVATE_EDGE_BIND: 'bind unix//run/orca-edge/http.sock|0660',
    PRIVATE_EDGE_SOURCE: 'socket_source'
  }
  const config = JSON.parse(
    execFileSync(binary, ['adapt', '--config', file, '--adapter', 'caddyfile'], {
      ...options,
      env,
      encoding: 'utf8',
      timeout: 15000
    })
  )
  const servers = Object.values(config.apps.http.servers)
  assert.equal(servers.length, 1)
  const [edge] = servers
  assert.deepEqual(edge.listen, ['unix//run/orca-edge/http.sock|0660'])
  mapRoutes(edge.routes)
  let endpoint
  if (process.platform === 'linux') {
    const socketPath = join(scratch, 'http.sock')
    edge.listen = [`unix/${socketPath}|0660`]
    endpoint = { socketPath }
  } else {
    const reservation = await listen()
    const port = reservation.address().port
    await new Promise((done) => reservation.close(done))
    edge.listen = [`127.0.0.1:${port}`]
    endpoint = { host: '127.0.0.1', port }
  }
  edge.automatic_https = { disable: true }
  const path = join(scratch, 'shared.json')
  writeFileSync(path, JSON.stringify(config), { flag: 'wx' })
  const child = spawn(binary, ['run', '--config', path], {
    ...options,
    env,
    stdio: ['ignore', 'ignore', 'inherit']
  })
  const closed = once(child, 'close')
  try {
    const routes = [
      ['cloud.edge.test', '/v1/web/me', 'api'],
      ['relay.edge.test', '/health', 'relay'],
      ['push.edge.test', '/health', 'push'],
      ['dist.edge.test', '/catalog/official.git/info/refs', 'catalog'],
      ['uploads.test', '/content/fixture', 'api']
    ]
    for (const [host, url, name] of routes) {
      const source = name === 'push' ? '2001:db8::12' : '192.0.2.12'
      let response
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          response = await probe(endpoint, host, url, source)
          break
        } catch (error) {
          if (
            !['ENOENT', 'ECONNREFUSED'].includes(error.code) ||
            child.exitCode !== null ||
            attempt === 99
          ) {
            throw error
          }
          await delay(50)
        }
      }
      assert.equal(response.status, 200)
      const credentials = host !== 'uploads.test' && name !== 'catalog'
      assert.deepEqual(JSON.parse(response.data), {
        name,
        host,
        path: url,
        source,
        forwardedFor: source,
        cookie: credentials,
        auth: credentials
      })
    }
    if (endpoint.socketPath) {
      assert.equal(statSync(endpoint.socketPath).mode & 0o777, 0o660)
    }
    console.log(
      `OK: shared Caddy source and credential isolation / ${routes.length} backends / ${endpoint.socketPath ? 'Unix socket' : 'loopback simulation'}`
    )
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
    }
    await closed
  }
}
