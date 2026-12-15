import {
  physicalSnapshot,
  baseOptions,
  stagePhysical,
  verifyPhysicalSnapshot,
  walPositionSQL
} from './physical.mjs'
import { streamCommand } from './backup.mjs'
import { createReadStream, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { readdir, copyFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

export async function verifyPhysical(pg, root, s, key) {
  const dir = join(root, 'physical'),
    target = join(root, 'cold')
  const sql = (statement) => pg.psql(['-XAt', '-d', 'orca_api', '-c', statement]).toString().trim()
  const wal = join(pg.workspace, 'archived')
  const walNames = async () => await readdir(wal)
  const snapshot = {
    dir,
    key,
    objects: s.storage,
    instance: s.instance,
    walNames,
    walPosition: () => sql(walPositionSQL),
    walStream: (name, save) => save(createReadStream(join(wal, name)))
  }
  await physicalSnapshot({
    ...snapshot,
    base: (save) => {
      pg.run('pg_basebackup', [...baseOptions, '--checkpoint=fast'])
      return streamCommand('tar', ['-cf', '-', '-C', 'base', '.'], { cwd: pg.workspace }, (p) => {
        p.stdin.end()
        return save(p.stdout)
      })
    }
  })

  sql(
    'CREATE TABLE physical_recovery_marker(v INTEGER); INSERT INTO physical_recovery_marker VALUES (781)'
  )
  const stop = sql('SELECT pg_walfile_name(pg_switch_wal())')
  sql('INSERT INTO physical_recovery_marker VALUES (782)')
  const end = sql('SELECT pg_walfile_name(pg_switch_wal())')
  const deadline = Date.now() + 12000
  while (sql(walPositionSQL).split(':')[2] !== end) {
    if (Date.now() > deadline) throw new Error('WAL archiver stalled')
    await new Promise((r) => setTimeout(r, 100))
  }
  await assert.rejects(
    physicalSnapshot({
      ...snapshot,
      walNames: async () => (await walNames()).filter((n) => n !== stop)
    }),
    /Gap/
  )
  await assert.rejects(
    physicalSnapshot({
      ...snapshot,
      walPosition: () => '999:' + sql(walPositionSQL).split(':').slice(1).join(':')
    }),
    /Cluster changed/
  )
  const sync = await physicalSnapshot(snapshot)
  assert(sync.added > 0)
  assert.equal((await physicalSnapshot(snapshot)).added, 0)
  await assert.rejects(
    stagePhysical(
      dir,
      join(root, 'bad-physical'),
      s.instance,
      randomBytes(32),
      pg.exe('pg_verifybackup')
    )
  )
  const checked = await verifyPhysicalSnapshot(dir, s.instance, key)
  const result = await stagePhysical(dir, target, s.instance, key, pg.exe('pg_verifybackup'))
  assert.deepEqual(checked, result)
  console.log('OK: PostgreSQL read-only full verification matches authenticated recovery manifest')
  assert.equal(result.count, sync.count)
  const data = join(target, 'data')
  for (const file of await readdir(join(target, 'wal')))
    await copyFile(join(target, 'wal', file), join(data, 'pg_wal', file))
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  probe.close()
  await once(probe, 'close')
  const socket = process.platform === 'win32' ? '' : ' -k .'
  try {
    pg.run('pg_ctl', [
      '-D',
      data,
      '-w',
      '-l',
      join(target, 'drill.log'),
      '-o',
      `-h 127.0.0.1 -p ${port} -c archive_mode=off${socket}`,
      'start'
    ])
    const read = (q) =>
      pg
        .psql(['-XAt', '-p', String(port), '-d', 'orca_api', '-c', q])
        .toString()
        .trim()
    assert.equal(read('SELECT sum(v) FROM physical_recovery_marker'), '1563')
    assert.equal(read('SELECT count(*) FROM accounts'), '2')
    assert.equal(read('SELECT count(*) FROM grants'), '0')
    for (const hash of read('SELECT hash FROM versions').split(/\s+/))
      assert(existsSync(join(target, 'objects', hash)))
  } finally {
    if (existsSync(join(data, 'postmaster.pid')))
      pg.run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'])
  }
  console.log(
    'OK: encrypted physical base / pg_verifybackup / WAL gap and wrong cluster refused / archived segment dedup / post-backup write restored on isolated second PostgreSQL port / object references'
  )
}
