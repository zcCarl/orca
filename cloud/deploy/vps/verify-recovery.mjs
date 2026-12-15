import { verifyPhysical } from './verify-physical.mjs'
import { verifyMonitor } from './verify-monitor.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'
import { backup, databases, unpack } from './backup.mjs'
import { randomBytes } from 'node:crypto'

export async function verifyRecovery(pg, root, s) {
  const key = Buffer.from(await readFile(join(root, 'offline', 'backup.key'), 'utf8'), 'base64url')
  await verifyPhysical(pg, root, s, key)
  await verifyMonitor(pg, root, s.instance, key)
  const target = join(root, 'encrypted-drill'),
    stage = join(root, 'verified-stage')
  const count = await backup(target, s.instance, key, s.storage, async (db, save) => {
    await save(Readable.from([pg.run('pg_dump', ['-Fc', '--no-owner', '--no-privileges', db])]))
  })
  assert(count > databases.length)
  await assert.rejects(unpack(target, join(root, 'invalid-key'), s.instance, randomBytes(32)))
  assert.equal(await unpack(target, stage, s.instance, key), count)
  for (const db of databases) {
    const restored = 'restored_' + db
    pg.run('createdb', ['-O', db, restored])
    pg.run('pg_restore', [
      '--no-owner',
      '--no-privileges',
      '--role=' + db,
      '-1',
      '-d',
      restored,
      join(stage, db)
    ])
  }
  const read = (sql) => pg.psql(['-d', 'restored_orca_api', '-XAt', '-c', sql]).toString().trim()
  assert.equal(read('SELECT COUNT(*) FROM accounts'), '2')
  assert(Number(read("SELECT COUNT(*) FROM audit WHERE action='revoked'")) >= 1)
  assert.equal(read('SELECT COUNT(*) FROM grants'), '0')
  const versions = read('SELECT hash FROM versions').split(/\s+/)
  assert(versions.length >= 3)
  for (const hash of versions) {
    assert(/^[a-f0-9]{64}$/.test(hash))
    assert((await readFile(join(stage, 'objects', hash))).length > 0)
  }
  const damaged = join(target, 'orca_relay.enc')
  const bytes = await readFile(damaged)
  bytes[0] ^= 1
  await writeFile(damaged, bytes)
  await assert.rejects(unpack(target, join(root, 'invalid-tag'), s.instance, key))
  console.log(
    'OK: PostgreSQL dump / authenticated backup / isolated restore of 3 databases / references and revocations / wrong key and damaged backup refused'
  )
}
