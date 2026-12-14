import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const work = mkdtempSync(join(tmpdir(), 'orca-network-inventory-'))
const dir = join(work, 'cloud', 'deploy', 'vps')
const script = join(dir, 'network-inventory.mjs')
const registry = join(dir, 'network-inventory.json')
const options = { cwd: work, windowsHide: true, encoding: 'utf8' }
const scan = (...args) => spawnSync(process.execPath, [script, ...args], options)
function reject(name) {
  const result = scan()
  assert.equal(result.status, 1)
  assert(result.stderr.includes(name), result.stderr)
  assert(!result.stderr.includes('synthetic-query'))
}
try {
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(work, 'src'))
  for (const name of ['network-targets.mjs', 'network-inventory.mjs', 'network-policies.json']) {
    copyFileSync(new URL(name, import.meta.url), join(dir, name))
  }
  const init = spawnSync('git', ['init', '--quiet'], options)
  assert.equal(init.status, 0, init.stderr)
  const file = join(work, 'src', 'example.ts')
  const original = 'fetch(endpoint)\n'
  writeFileSync(file, original)
  reject('src/example.ts:1')
  const proposed = scan('--propose')
  assert.equal(proposed.status, 0, proposed.stderr)
  const entry = JSON.parse(proposed.stdout)['src/example.ts']
  writeFileSync(
    registry,
    JSON.stringify({ 'src/example.ts': entry.replace('UNREVIEWED', 'client') })
  )
  assert.equal(scan().status, 0)
  writeFileSync(file, "fetch('https://login.onorca.dev/?synthetic-query')\n")
  reject('src/example.ts:1')
  writeFileSync(file, `${original}new WebSocket(service)\n`)
  reject('src/example.ts:1,2')
  writeFileSync(file, `${original}fetchImpl(url)\nnew Lark.WSClient(config)\n`)
  reject('src/example.ts:1,2,3')
  writeFileSync(file, "import { resolve4 } from 'node:dns/promises'\n")
  reject('src/example.ts:1')
  writeFileSync(file, "const socket = dgram.createSocket('udp4')\n")
  reject('src/example.ts:1')
  const compose = join(dir, 'compose.shared.yaml')
  writeFileSync(compose, "services:\n  edge:\n    ports:\n      - '443:443'\n")
  reject('cloud/deploy/vps/compose.shared.yaml:3,4')
  writeFileSync(compose, 'services: {}\n')
  const caddy = join(dir, 'Caddyfile')
  writeFileSync(caddy, 'example.test {\n  reverse_proxy api:8080\n}\n')
  reject('cloud/deploy/vps/Caddyfile:2')
  writeFileSync(caddy, '')
  writeFileSync(file, `${original}client.connect(config)\n`)
  reject('src/example.ts:1,2')
  writeFileSync(file, original)
  writeFileSync(registry, '{}')
  reject('src/example.ts:1')
  const stale = { 'src/example.ts': entry.replace('UNREVIEWED', 'client'), 'src/old.ts': entry }
  writeFileSync(registry, JSON.stringify(stale))
  reject('Remove stale network entry: src/old.ts')
  console.log('OK: new, changed, missing and stale entries refused; target not logged')
} finally {
  rmSync(work, { recursive: true, force: true })
}
