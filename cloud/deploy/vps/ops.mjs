import {
  physicalSnapshot,
  baseOptions,
  stagePhysical,
  verifyPhysicalSnapshot,
  walPositionSQL
} from './physical.mjs'
import { execFileSync } from 'node:child_process'
import { createReadStream, readFileSync, existsSync } from 'node:fs'
import { preflight } from './preflight.mjs'
import { edgeOverlay, verifyCompose } from './ingress.mjs'
import { monitor } from './monitor.mjs'
import { join, resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { backup, databases, streamCommand, unpack } from './backup.mjs'

const [, , dir, command, ...args] = process.argv
if (!dir || !command)
  throw new Error(
    'node ops.mjs <absolute instance directory> <preflight|check|status|monitor|build|up|stop|bootstrap|drain|upgrade|backup|restore-isolated|physical-base|archive-wal|verify-physical|stage-physical> [args]'
  )
const cwd = fileURLToPath(new URL('.', import.meta.url))
const file = join(resolve(dir), 'instance.env')
const values = parseEnv(readFileSync(file, 'utf8'))
const project = values.COMPOSE_PROJECT_NAME
if (resolve(values.PRIVATE_DIR) !== resolve(dir) || !/^orca-private-[0-9a-f]{20}$/.test(project))
  throw new Error('invalid instance directory')
const isolated = command === 'restore-isolated'
const name = isolated ? `${project}-drill-${Date.now()}` : project
const env = { ...process.env, ...values, COMPOSE_PROJECT_NAME: name, COMPOSE_PROFILES: '', ORCA_BACKGROUND_LAUNCH: '1' }
if (command !== 'stage-physical' && command !== 'verify-physical') {
  for (const field of ['PRIVATE_PG_SHA256', 'PRIVATE_CADDY_SHA256']) {
    if (!/^[a-f0-9]{64}$/.test(values[field] ?? ''))
      throw new Error(`Missing approved ${field} in instance.env`)
  }
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(values.PRIVATE_TAG ?? '') ||
    values.PRIVATE_TAG === 'local'
  )
    throw new Error('Provide a unique PRIVATE_TAG in instance.env')
}
const base = ['compose', '-p', name, '--env-file', file, '-f', 'compose.yaml']
if (['preflight', 'check', 'build', 'up', 'upgrade'].includes(command)) {
  base.push('-f', edgeOverlay(values, resolve(dir)))
}
const pushEnabled = values.PRIVATE_PUSH_ENABLED === 'true'
if (pushEnabled || command === 'stop') base.push('--profile', 'push')
const run = (...params) =>
  execFileSync('docker', [...base, ...params], { cwd, env, windowsHide: true, stdio: 'inherit' })
const db = (params, connect) =>
  streamCommand('docker', [...base, 'exec', '-T', 'db', ...params], { env, cwd }, connect)
const key = () => {
  if (!args[1]) throw new Error('specify the path of the separate backup key')
  const value = Buffer.from(readFileSync(args[1], 'utf8').trim(), 'base64url')
  if (value.length !== 32) throw new Error('invalid backup key')
  return value
}
function checkOffline() {
  const { pin, revision, firstCertificateExpiry } = preflight(dir, values, cwd)
  console.log('Ingress mode:', values.PRIVATE_EDGE_MODE)
  console.log('Offline preflight passed:', { pin, revision, firstCertificateExpiry })
}
function check() {
  checkOffline()
  verifyCompose(
    JSON.parse(
      execFileSync('docker', [...base, 'config', '--format', 'json'], {
        cwd,
        env,
        windowsHide: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      })
    ),
    values
  )
  run(
    'run',
    '--rm',
    '--no-deps',
    '--entrypoint',
    'caddy',
    'edge',
    'validate',
    '--config',
    '/etc/caddy/Caddyfile',
    '--adapter',
    'caddyfile'
  )
}
function stopDisabledPush() {
  if (!pushEnabled) run('--profile', 'push', 'stop', 'push')
}
function drain() {
  run('run', '--rm', '--no-deps', 'operator', 'drain')
}
switch (command) {
  case 'preflight':
    checkOffline()
    break
  case 'check':
    check()
    break
  case 'status':
    run('ps')
    run('run', '--rm', '--no-deps', 'operator', 'status')
    break
  case 'monitor': {
    if (args.length !== 2)
      throw new Error('monitor requires physical snapshot directory and separate backup key path')
    const capture = (...params) =>
      execFileSync('docker', [...base, ...params], {
        cwd,
        env,
        windowsHide: true,
        stdio: 'pipe',
        encoding: 'utf8',
        timeout: 20000,
        maxBuffer: 65536
      }).trim()
    const result = await monitor({
      dir,
      instance: project,
      snapshot: resolve(args[0]),
      key,
      push: values.PRIVATE_PUSH_ENABLED === 'true',
      certificates: () => preflight(dir, values, cwd).firstCertificateExpiry,
      sql: (database, statement) =>
        capture(
          'exec',
          '-T',
          'db',
          'psql',
          '-XqAt',
          '-U',
          'private_admin',
          '-d',
          database,
          '-v',
          'ON_ERROR_STOP=1',
          '-c',
          statement
        ),
      databaseDisk: () => {
        const row = capture('exec', '-T', 'db', 'df', '-Pk', '/var/lib/postgresql')
          .split('\n')
          .at(-1)
          .trim()
          .split(/\s+/)
        return { blocks: Number(row.at(-5)), bavail: Number(row.at(-3)), bsize: 1024 }
      },
      authentication: () =>
        JSON.parse(
          capture('run', '--rm', '-T', '--no-deps', '--pull', 'never', 'operator', 'auth-status')
        ),
      relay: () =>
        JSON.parse(
          capture('run', '--rm', '-T', '--no-deps', '--pull', 'never', 'operator', 'status')
        )
    })
    console.log(JSON.stringify(result))
    if (!result.ok) process.exitCode = 2
    break
  }
  case 'build':
    check()
    run('build')
    break
  case 'stop':
    run('stop')
    break
  case 'up':
    check()
    stopDisabledPush()
    run('up', '-d', '--wait', '--no-build')
    break
  case 'bootstrap': {
    if (!/^[^@\s]+@[^@\s]+$/.test(args[0] ?? '')) throw new Error('expected email')
    run('exec', '-T', 'api', 'node', 'apps/private-api/dist/index.js', 'bootstrap', args[0])
    break
  }
  case 'drain':
    drain()
    break
  case 'upgrade': {
    if (!values.PRIVATE_TAG || values.PRIVATE_TAG === 'local')
      throw new Error('set a unique PRIVATE_TAG in instance.env and build before upgrading')
    check()
    stopDisabledPush()
    drain()
    await new Promise((done) => setTimeout(done, 5500))
    run(
      'up',
      '-d',
      '--no-build',
      '--wait',
      '--force-recreate',
      '--no-deps',
      'api',
      'worker',
      'catalog',
      'relay',
      ...(values.PRIVATE_PUSH_ENABLED === 'true' ? ['push'] : []),
      'edge'
    )
    break
  }
  case 'physical-base':
  case 'archive-wal': {
    const archive = '/var/lib/postgresql/archive'
    const stream = (params, save) =>
      db(params, (p) => {
        p.stdin.end()
        return save(p.stdout)
      })
    const result = await physicalSnapshot({
      dir: resolve(args[0]),
      instance: project,
      key: key(),
      objects: join(dir, 'objects'),
      base:
        command === 'physical-base'
          ? (save) =>
              streamCommand(
                'docker',
                [
                  ...base,
                  'run',
                  '-T',
                  '--rm',
                  '--no-deps',
                  'physical',
                  'pg_basebackup "$@" && tar -cf - -C base .',
                  'backup',
                  ...baseOptions
                ],
                { env, cwd },
                (p) => {
                  p.stdin.end()
                  return save(p.stdout)
                }
              )
          : undefined,
      walPosition: async () =>
        execFileSync(
          'docker',
          [
            ...base,
            'exec',
            '-T',
            'db',
            'psql',
            '-XAt',
            '-U',
            'private_admin',
            '-d',
            'postgres',
            '-v',
            'ON_ERROR_STOP=1',
            '-c',
            walPositionSQL
          ],
          { cwd, env, windowsHide: true, encoding: 'utf8' }
        ),
      walNames: async () =>
        execFileSync('docker', [...base, 'exec', '-T', 'db', 'ls', '-1', archive], {
          cwd,
          env,
          windowsHide: true,
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024
        }).split(/\r?\n/),
      walStream: (name, save) => stream(['cat', join(archive, name)], save)
    })
    console.log('Encrypted physical snapshot', result)
    break
  }
  case 'verify-physical': {
    if (args.length !== 2)
      throw new Error('verify-physical requires snapshot directory and separate backup key path')
    try {
      const result = await verifyPhysicalSnapshot(resolve(args[0]), project, key())
      console.log(JSON.stringify({ ok: true, ...result }))
    } catch {
      console.log(JSON.stringify({ ok: false, error: 'physical_verification_failed' }))
      process.exitCode = 2
    }
    break
  }
  case 'stage-physical': {
    if (!args[2]) throw new Error('Provide a new offline staging directory')
    const result = await stagePhysical(resolve(args[0]), resolve(args[2]), project, key())
    console.log('Verified physical base, WAL and objects. No database started.', result)
    break
  }
  case 'backup': {
    const count = await backup(
      resolve(args[0]),
      project,
      key(),
      join(dir, 'objects'),
      (database, save) =>
        db(
          ['pg_dump', '-U', 'private_admin', '-Fc', '--no-owner', '--no-privileges', database],
          (p) => {
            p.stdin.end()
            return save(p.stdout)
          }
        )
    )
    console.log('Encrypted databases and objects:', count)
    break
  }
  case 'restore-isolated': {
    if (!args[2]) throw new Error('provide a new empty staging path; never use a live instance')
    const stage = resolve(args[2])
    await unpack(resolve(args[0]), stage, project, key())
    console.log('Isolated database-only project:', name)
    run('up', '-d', '--wait', '--no-deps', 'db')
    for (const database of databases)
      await db(
        [
          'pg_restore',
          '--no-privileges',
          '--no-owner',
          '--role=' + database,
          '-U',
          'private_admin',
          '-1',
          '-d',
          database
        ],
        async (p) => {
          p.stdout.resume()
          await pipeline(createReadStream(join(stage, database)), p.stdin)
        }
      )
    run(
      'exec',
      '-T',
      'db',
      'psql',
      '-U',
      'private_admin',
      '-d',
      'orca_api',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      'SELECT count(*) AS accounts FROM accounts; SELECT count(*) AS revoked FROM audit WHERE action=$$revoked$$;'
    )
    run('stop', 'db')
    console.log(
      'Restored in isolation. No edge, API, gateway or worker started. Keep staging private.'
    )
    break
  }
  default:
    throw new Error('unknown command')
}
