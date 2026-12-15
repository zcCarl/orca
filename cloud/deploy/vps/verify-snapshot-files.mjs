import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import {
  physicalHealth,
  physicalSnapshot,
  stagePhysical,
  verifyPhysicalSnapshot
} from './physical.mjs'
import { monitor } from './monitor.mjs'

if (process.env.ORCA_BACKGROUND_LAUNCH !== '1' || process.env.NODE_ENV === 'production')
  throw new Error('Isolated background test required')
const root = await mkdtemp(join(tmpdir(), 'orca-snapshot-files-'))
const dir = join(root, 'generation')
const objects = join(root, 'objects')
const instance = 'synthetic'
const key = randomBytes(32)
const wal = (n) => '0000000100000000' + n.toString(16).padStart(8, '0')
const position = () => `42:${wal(4)}:${wal(3)}`
const options = {
  dir,
  objects,
  instance,
  key,
  walPosition: position,
  walNames: async () => [wal(1), wal(2), wal(3)],
  walStream: async (name, save) => {
    await save(Readable.from([Buffer.alloc(16777216, 7)]))
    const entries = (await readdir(dir)).filter((file) => file.endsWith('.enc'))
    for (const file of entries) {
      if (name === wal(2) && !seen.has(file)) middle = file
      seen.add(file)
    }
  }
}
let middle
const seen = new Set()
try {
  await mkdir(objects)
  const sample = Buffer.from('synthetic snapshot object')
  const digest = createHash('sha256').update(sample).digest('hex')
  await writeFile(join(objects, digest), sample, { flag: 'wx' })
  let first = true
  await physicalSnapshot({
    ...options,
    walPosition: () => {
      if (!first) return position()
      first = false
      return `42:${wal(1)}:`
    },
    base: (save) => save(Readable.from(['synthetic base']))
  })
  const manifest = join(dir, 'snapshot.enc')
  const before = await readFile(manifest)
  const health = () => physicalHealth(dir, key, instance, position())
  assert.equal((await health()).missingCompletedSegments, 0)
  const files = (await readdir(dir)).filter(
    (f) => f.endsWith('.enc') && f !== 'snapshot.enc' && !seen.has(f)
  )
  assert.equal(files.length, 1)
  assert.ok(middle)
  async function refused(name) {
    await assert.rejects(health())
    await assert.rejects(verifyPhysicalSnapshot(dir, instance, key))
    const result = await monitor({
      dir: root,
      snapshot: dir,
      instance,
      key: () => key,
      sql: () => position()
    })
    assert.ok(result.alerts.includes('backup_unavailable'))
    await assert.rejects(physicalSnapshot(options))
    const target = join(root, name)
    await assert.rejects(stagePhysical(dir, target, instance, key))
    await assert.rejects(readdir(target), { code: 'ENOENT' })
    assert.ok(before.equals(await readFile(manifest)))
  }
  const missing = join(dir, middle)
  const saved = join(root, 'saved')
  await rename(missing, saved)
  await refused('missing-middle')
  await rename(saved, missing)
  const objectFile = join(dir, files[0])
  await rename(objectFile, saved)
  await writeFile(objectFile, Buffer.alloc(sample.length - 1), { flag: 'wx' })
  await refused('truncated-object')
  await rm(objectFile)
  await rename(saved, objectFile)
  const pristine = await readFile(objectFile)
  const changed = Buffer.from(pristine)
  changed[0] ^= 1
  await writeFile(objectFile, changed)
  assert.equal((await health()).through, wal(3))
  await assert.rejects(verifyPhysicalSnapshot(dir, instance, key))
  assert.ok(before.equals(await readFile(manifest)))
  await writeFile(objectFile, pristine)
  const entries = await readdir(dir)
  const checked = await verifyPhysicalSnapshot(dir, instance, key)
  assert.equal(checked.count, 5)
  assert.deepEqual(await readdir(dir), entries)
  assert.ok(before.equals(await readFile(manifest)))
  console.log(
    'OK: equal-length ciphertext damage rejected by read-only full verification; intact snapshot accepted without staging'
  )
  assert.equal((await physicalSnapshot(options)).added, 0)
  assert.equal((await health()).through, wal(3))
  console.log(
    'OK: missing middle WAL and truncated object denied before sync and staging; monitor alarm; unchanged manifest; restored files accepted'
  )
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
