import { mkdirSync, writeFileSync, unlinkSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Never use the system cluster, user profiles or settings on the developer machine.
export async function isolatedPostgres(temp, cleanups) {
  const bin = process.env.PRIVATE_TEST_PG_BIN
  if (!bin) return null
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  probe.close()
  await once(probe, 'close')
  const data = join(temp, 'pg'),
    secret = () => randomBytes(30).toString('base64url')
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('PG'))
  )
  Object.assign(env, {
    PGPASSWORD: secret(),
    PGUSER: 'private_admin',
    PGHOST: '127.0.0.1',
    PGDATABASE: 'postgres',
    PGPORT: String(port),
    API_DB_PASSWORD: secret(),
    RELAY_DB_PASSWORD: secret(),
    PUSH_DB_PASSWORD: secret()
  })
  const exe = (name) => join(bin, process.platform === 'win32' ? name + '.exe' : name)
  const run = (name, args, input) =>
    execFileSync(exe(name), args, {
      cwd: temp,
      env,
      windowsHide: true,
      stdio: name === 'pg_ctl' ? 'ignore' : 'pipe',
      input,
      timeout: 45000
    })
  const pass = join(temp, 'initial.pw')
  writeFileSync(pass, env.PGPASSWORD + '\n', { flag: 'wx', mode: 0o600 })
  run('initdb', [
    '-D',
    data,
    '--no-locale',
    '-E',
    'UTF8',
    '-U',
    env.PGUSER,
    '--pwfile=' + pass,
    '-A',
    'scram-sha-256'
  ])
  unlinkSync(pass)
  mkdirSync(join(temp, 'archived'), { mode: 0o700 })
  cleanups.push(async () => {
    if (existsSync(join(data, 'postmaster.pid')))
      run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'])
  })
  const socket = process.platform === 'win32' ? '' : ' -k .'
  run('pg_ctl', [
    '-D',
    data,
    '-w',
    '-l',
    join(temp, 'pg.log'),
    '-o',
    `-h 127.0.0.1 -p ${port} -c archive_mode=on -c archive_library=basic_archive -c basic_archive.archive_directory=../archived${socket}`,
    'start'
  ])
  const psql = (args, sql) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', ...args], sql)
  psql(['-f', fileURLToPath(new URL('./roles.sql', import.meta.url))])
  const url = (role) =>
    `postgres://orca_${role}:${env[role.toUpperCase() + '_DB_PASSWORD']}@127.0.0.1:${port}/orca_${role}`
  console.log('OK: isolated PostgreSQL / separate API, Relay and Push owners')
  return {
    exe,
    workspace: temp,
    data,
    api: url('api'),
    relay: url('relay'),
    push: url('push'),
    run,
    psql
  }
}
