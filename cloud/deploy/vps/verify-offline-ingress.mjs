import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
assert.equal(process.platform, 'linux')
assert(process.getuid() && process.getgid(), 'Use a non-root account and group')
assert.equal(process.argv.length, 3, 'Pass the trusted unpacked deploy/vps directory')
const cwd = resolve(process.argv[2])
const { edgeOverlay, verifyCompose } = await import(pathToFileURL(join(cwd, 'ingress.mjs')))
const project = 'orca-private-00000000000000000000'
const scratch = mkdtempSync(join(tmpdir(), 'orca-edge-'))
const fixture = join(scratch, 'instance')
const socket = join(scratch, project)
const base = 'orca.fixture.test'
const content = 'files.attachments.invalid'
const names = ['cloud', 'relay', 'push', 'share', 'connect', 'dist', 'oidc']
  .map((label) => `${label}.${base}`)
  .concat(content)
  .sort()
const env = {
  PATH: process.env.PATH,
  HOME: scratch,
  DOCKER_CONFIG: scratch,
  DOCKER_HOST: `unix://${scratch}/absent.sock`,
  ORCA_BACKGROUND_LAUNCH: '1',
  COMPOSE_DISABLE_ENV_FILE: '1',
  COMPOSE_PROJECT_NAME: project,
  SERVICE_UID: String(process.getuid()),
  PRIVATE_DOMAIN: base,
  CONTENT_DOMAIN: content,
  PRIVATE_DIR: fixture,
  PRIVATE_CADDY_SHA256: 'a'.repeat(64),
  PRIVATE_PG_SHA256: 'b'.repeat(64),
  PRIVATE_TAG: 'fixture',
  API_DB_PASSWORD: 'fixture',
  RELAY_DB_PASSWORD: 'fixture',
  PUSH_DB_PASSWORD: 'fixture',
  PG_ADMIN_PASSWORD: 'fixture',
  ASSIGNMENT_KEY: 'fixture'
}
function compose(values, ...args) {
  return execFileSync('docker', ['compose', ...args], {
    env: values,
    cwd,
    windowsHide: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}
function check(mode, push) {
  const shared = mode === 'shared'
  const values = { ...env, PRIVATE_EDGE_MODE: mode, PRIVATE_PUSH_ENABLED: String(push) }
  if (shared) {
    values.PRIVATE_PROXY_GID = String(process.getgid())
    values.PRIVATE_SOCKET_DIR = socket
  }
  const overlay = edgeOverlay(values, fixture)
  assert.equal(overlay, `compose.${mode}.yaml`)
  const config = JSON.parse(
    compose(
      values,
      '-p',
      project,
      '--env-file',
      join(fixture, 'empty.env'),
      '-f',
      'compose.yaml',
      '-f',
      overlay,
      ...(push ? ['--profile', 'push'] : []),
      'config',
      '--format',
      'json'
    )
  )
  verifyCompose(config, values)
  const expected = ['api', 'catalog', 'db', 'edge', 'relay', 'worker']
  if (push) {
    expected.push('push')
  }
  assert.deepEqual(Object.keys(config.services).sort(), expected.sort())
  const { edge, relay, api, worker } = config.services
  assert.equal(edge.environment.PRIVATE_DOMAIN, base)
  assert.equal(edge.environment.CONTENT_DOMAIN, content)
  assert.equal(relay.environment.ORCA_RELAY_AUTH_ISSUER, `https://cloud.${base}`)
  assert.equal(relay.environment.ORCA_RELAY_PUBLIC_URL, `https://relay.${base}`)
  assert.equal(relay.environment.ORCA_RELAY_CELL_URL, `https://relay.${base}`)
  assert.equal(api.environment.PRIVATE_PUSH_ENABLED, String(push))
  assert.equal(worker.environment.PRIVATE_PUSH_ENABLED, String(push))
  if (push) {
    assert.equal(config.services.push.environment.ORCA_PUSH_PUBLIC_URL, `https://push.${base}`)
  }
  assert.equal(config.networks.backend.internal, true)
  if (shared) {
    assert.equal(edge.read_only, true)
    assert.equal(edge.ports?.length ?? 0, 0)
    assert.equal(edge.environment.PRIVATE_EDGE_BIND, 'bind unix//run/orca-edge/http.sock|0660')
  } else {
    assert.deepEqual(edge.ports.map((p) => `${p.published}/${p.protocol}`).sort(), [
      '443/tcp',
      '443/udp',
      '80/tcp'
    ])
    assert(!edge.volumes.some((v) => v.target === '/run/orca-edge'))
  }
  const text = readFileSync(join(cwd, 'Caddyfile'), 'utf8')
  const routes = [...text.matchAll(/^\{\$PRIVATE_SITE_SCHEME\}(\S+) \{$/gm)].map((m) =>
    m[1]
      .replace('{$PRIVATE_DOMAIN}', edge.environment.PRIVATE_DOMAIN)
      .replace('{$CONTENT_DOMAIN}', edge.environment.CONTENT_DOMAIN)
  )
  assert.deepEqual(routes.sort(), names)
  config.services.api.ports = [{ target: 8080, published: '8080', protocol: 'tcp' }]
  assert.throws(() => verifyCompose(config, values), /Unexpected port/)
  delete config.services.api.ports
  if (shared) {
    edge.ports = [{ target: 80, published: '80', protocol: 'tcp' }]
  } else {
    edge.ports.pop()
  }
  assert.throws(() => verifyCompose(config, values), /Unexpected/)
  console.log(
    `OK: ${mode}, Push profile ${push ? 'on' : 'off'}, ${expected.length} services, eight site declarations, ingress policy and invalid publication checks`
  )
}

mkdirSync(fixture, { mode: 0o700 })
mkdirSync(socket)
chmodSync(socket, 0o710)
const fixtures = ['empty.env', 'worker.env', 'push.env'].map((file) => join(fixture, file))
for (const file of fixtures) {
  writeFileSync(file, '', { flag: 'wx' })
}
try {
  console.log(compose(env, 'version').trim())
  for (const mode of ['dedicated', 'shared']) {
    check(mode, false)
    check(mode, true)
  }
  console.log(
    'OK: synthetic Compose rendering only; nonexistent daemon socket, no service start or port binding'
  )
} finally {
  for (const file of fixtures) {
    unlinkSync(file)
  }
  rmdirSync(socket)
  rmdirSync(fixture)
  rmdirSync(scratch)
}
