import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { parseEnv } from 'node:util'
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { extract } from 'tar'
import { packageFiles } from './pack.mjs'
import { checkPackagedSites } from './verify-site-boundary.mjs'

if (process.env.ORCA_BACKGROUND_LAUNCH !== '1' || !process.argv[2]?.endsWith('.tgz')) {
  throw new Error('Use ORCA_BACKGROUND_LAUNCH=1 node verify-package.mjs <archive.tgz>')
}

const source = fileURLToPath(new URL('../../', import.meta.url))
const archive = resolve(process.argv[2])
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const scratch = mkdtempSync(join(tmpdir(), 'orca-release-drill-'))
const release = join(scratch, 'release')
const deploy = join(release, 'deploy/vps')

async function unpack() {
  const copy = join(scratch, 'package.tgz')
  copyFileSync(archive, copy)
  const sha = digest(copy)
  assert.equal(
    readFileSync(`${archive}.sha256`, 'utf8').trim(),
    `${sha}  ${basename(archive)}`,
    'Release digest mismatch'
  )
  const files = packageFiles()
  const missing = new Set(files)
  let invalid = false
  mkdirSync(release, { mode: 0o700 })
  await extract({
    file: copy,
    cwd: release,
    strict: true,
    keep: true,
    filter(name, entry) {
      if (
        entry.type !== 'File' ||
        !missing.delete(name) ||
        entry.size !== statSync(join(source, name)).size
      ) {
        invalid = true
        return false
      }
      return true
    }
  })
  assert(!invalid && !missing.size, 'Archive does not match the release allowlist')
  for (const name of files) {
    assert.equal(digest(join(release, name)), digest(join(source, name)), name)
  }
  console.log('OK: archive digest, exact allowlist and content:', files.length, sha)
}

async function checkPhysicalCommand(dir, run) {
  const { physicalSnapshot } = await import(pathToFileURL(join(deploy, 'physical.mjs')))
  const snapshot = join(scratch, 'test-snapshot')
  const keyPath = join(scratch, 'offline-detached', 'backup.key')
  const instance = parseEnv(readFileSync(join(dir, 'instance.env'), 'utf8')).COMPOSE_PROJECT_NAME
  const through = '000000010000000000000001'
  const next = '000000010000000000000002'
  const objects = join(scratch, 'test-objects')
  mkdirSync(objects, { mode: 0o700 })
  const object = Buffer.from('synthetic-object-only')
  writeFileSync(join(objects, createHash('sha256').update(object).digest('hex')), object, {
    flag: 'wx',
    mode: 0o600
  })
  let started = false
  const saved = await physicalSnapshot({
    dir: snapshot,
    instance,
    objects,
    key: Buffer.from(readFileSync(keyPath, 'utf8').trim(), 'base64url'),
    base: async (save) => {
      await save(Readable.from(['test-base']))
      started = true
    },
    walNames: async () => [through],
    walPosition: () => (started ? `42:${next}:${through}` : `42:${through}:`),
    walStream: (_name, save) => save(Readable.from([Buffer.alloc(16777216, 1)]))
  })
  const inventory = () =>
    readdirSync(snapshot)
      .sort()
      .map((name) => [name, digest(join(snapshot, name))])
  const before = inventory()
  const verify = () => run('verify-physical', snapshot, keyPath)
  const result = JSON.parse(verify())
  assert.deepEqual(Object.keys(result).sort(), ['count', 'created', 'ok', 'through', 'updated'])
  assert.equal(result.ok, true)
  assert.equal(result.count, 3)
  assert.equal(result.through, through)
  assert.equal(result.updated, saved.updated)
  assert.deepEqual(inventory(), before)
  const files = readdirSync(snapshot).filter(
    (name) =>
      /^[a-f0-9]{24}\.enc$/.test(name) && statSync(join(snapshot, name)).size === object.length
  )
  assert.equal(files.length, 1)
  const damaged = join(snapshot, files[0])
  const bytes = readFileSync(damaged)
  bytes[0] ^= 1
  writeFileSync(damaged, bytes)
  const afterDamage = inventory()
  assert.throws(verify, (error) => {
    assert.equal(error.status, 2)
    assert.deepEqual(JSON.parse(error.stdout), { ok: false, error: 'physical_verification_failed' })
    assert.equal(error.stderr, '')
    return true
  })
  assert.deepEqual(inventory(), afterDamage)
  console.log(
    'OK: packaged verify-physical / intact exit 0 / equal-length corruption exit 2 / unchanged snapshot directory'
  )
}

async function drill() {
  const { initialize } = await import(pathToFileURL(join(deploy, 'init.mjs')))
  const dir = join(scratch, 'instance')
  initialize(
    dir,
    'orca.fixture-primary-21.com',
    'files.fixture-content-21.net',
    process.env.OPENSSL_BIN
  )
  await checkPackagedSites(deploy, dir)
  renameSync(join(dir, 'offline'), join(scratch, 'offline-detached'))
  appendFileSync(
    join(dir, 'instance.env'),
    `\nPRIVATE_TAG=drill\nPRIVATE_PG_SHA256=${'1'.repeat(64)}\nPRIVATE_CADDY_SHA256=${'2'.repeat(64)}\nPRIVATE_PUSH_ENABLED=true\n`
  )
  const run = (command, ...args) =>
    execFileSync(process.execPath, [join(deploy, 'ops.mjs'), dir, command, ...args], {
      cwd: scratch,
      windowsHide: true,
      timeout: 15000,
      stdio: 'pipe',
      encoding: 'utf8',
      env: { SystemRoot: process.env.SystemRoot, PATH: '', ORCA_BACKGROUND_LAUNCH: '1' }
    })
  for (const cmd of ['preflight', 'check', 'build', 'up', 'upgrade']) {
    assert.throws(() => run(cmd), /Select PRIVATE_EDGE_MODE explicitly/)
  }
  const settings = join(dir, 'instance.env')
  const current = readFileSync(settings, 'utf8')
  writeFileSync(settings, `${current}\nPRIVATE_EDGE_MODE=shared\nPRIVATE_PROXY_GID=0\n`)
  assert.throws(() => run('up'), /Shared ingress requires Linux/)
  writeFileSync(
    settings,
    `${current}\nPRIVATE_EDGE_MODE=dedicated\nPRIVATE_SOCKET_DIR=/existing-proxy\n`
  )
  assert.throws(() => run('upgrade'), /dedicated must not have socket settings/)
  const dedicated = `${current}\nPRIVATE_EDGE_MODE=dedicated\n`
  writeFileSync(
    settings,
    dedicated.replace('files.fixture-content-21.net', 'files.fixture-primary-21.com')
  )
  for (const cmd of ['preflight', 'check', 'build', 'up', 'upgrade']) {
    assert.throws(() => run(cmd), /different registered domain/)
  }
  writeFileSync(settings, dedicated)
  console.log('OK: same-site content refused before Docker in every launch path')
  console.log(
    'OK: missing or ambiguous ingress mode and invalid socket group rejected before Docker'
  )
  const pin = createHash('sha256')
    .update(readFileSync(join(dir, 'public/config.pub'), 'utf8').trim())
    .digest('hex')
  if (process.platform !== 'win32') {
    const sql = join(deploy, 'roles.sql')
    chmodSync(sql, 0o600)
    assert.throws(() => run('preflight'), /PostgreSQL must read/)
    chmodSync(sql, 0o644)
  }
  assert(
    run('preflight').includes(pin),
    'Preflight did not report the expected instance fingerprint'
  )
  assert.throws(
    () =>
      run(
        'monitor',
        join(scratch, 'missing-snapshot'),
        join(scratch, 'offline-detached', 'backup.key')
      ),
    (error) => {
      assert.equal(error.status, 2)
      const report = JSON.parse(error.stdout)
      assert.equal(report.ok, false)
      for (const item of [
        'backup',
        'databaseDisk',
        'archive',
        'push',
        'connector',
        'authentication',
        'relay'
      ]) {
        assert.ok(report.alerts.includes(`${item}_unavailable`))
      }
      assert.ok(report.metrics.certificates.remainingSeconds > 0)
      assert.ok(!error.stdout.includes(scratch) && !error.stdout.includes('backup.key'))
      return true
    }
  )
  console.log('OK: packaged monitor without Docker reports independent alarms and exit 2')
  await checkPhysicalCommand(dir, run)
  copyFileSync(join(dir, 'relay/relay.key'), join(dir, 'operator/operator.key'))
  for (const cmd of ['preflight', 'check', 'build', 'up', 'upgrade']) {
    assert.throws(() => run(cmd), /Invalid internal certificate or key for operator/)
  }
  console.log(
    'OK: packaged preflight without offline keys, invalid operator key rejected before Docker'
  )
}

function rebuild() {
  let binary = 'pnpm'
  if (process.platform === 'win32') {
    binary = (process.env.PATH || '')
      .split(delimiter)
      .filter(Boolean)
      .flatMap((dir) => ['pnpm.exe', 'pnpm.native.exe'].map((name) => join(dir, name)))
      .find((path) => existsSync(path))
    if (!binary) {
      throw new Error('Place the pnpm executable on PATH for the offline build check')
    }
  }
  for (const args of [
    ['install', '--offline', '--frozen-lockfile'],
    ['build:libs'],
    ['--filter', './apps/*', 'build']
  ]) {
    execFileSync(binary, args, {
      cwd: release,
      windowsHide: true,
      stdio: 'inherit',
      timeout: 240000,
      env: { ...process.env, npm_config_offline: 'true', COREPACK_ENABLE_NETWORK: '0' }
    })
  }
  const packages = packageFiles().filter((name) => name.endsWith('/package.json'))
  for (const name of packages) {
    const entry = join(release, dirname(name), 'dist/index.js')
    assert(statSync(entry).size > 0, `No compiled entry for ${name}`)
    execFileSync(process.execPath, ['--check', entry], { cwd: release, windowsHide: true })
  }
  console.log('OK: offline rebuild and compiled entry checks:', packages.length)
}

try {
  await unpack()
  await drill()
  rebuild()
} finally {
  if (
    dirname(scratch) === resolve(tmpdir()) &&
    basename(scratch).startsWith('orca-release-drill-')
  ) {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 4 })
  }
}
