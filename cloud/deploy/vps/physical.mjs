import { createCipheriv, createDecipheriv, randomBytes, createHash, createHmac } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { open, unlink, mkdir, readFile, readdir, lstat, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { execFileSync } from 'node:child_process'
import { Transform, Writable } from 'node:stream'

const segment = /^[A-F0-9]{24}$/
// This deployment initializes PostgreSQL with 16 MiB WAL segments, one primary per generation.
export const walPositionSQL = `SELECT system_identifier::text||':'||pg_walfile_name(pg_current_wal_insert_lsn()+1)||':'||coalesce(last_archived_wal,'') FROM pg_control_system(), pg_stat_archiver WHERE pg_size_bytes(current_setting('wal_segment_size'))=16777216`
function position(value) {
  const [cluster, current, last] = value.trim().split(':')
  if (!/^\d+$/.test(cluster) || !segment.test(current))
    throw new Error('Unsupported PostgreSQL WAL geometry or identity')
  return { cluster, current, last }
}
function sequence(name) {
  const low = Number.parseInt(name.slice(-8), 16)
  if (low > 255) throw new Error('Unexpected WAL segment number')
  return Number.parseInt(name.slice(8, 16), 16) * 256 + low
}
function validateChain(manifest) {
  const { first, through } = manifest
  if (!segment.test(first) || !segment.test(through)) throw new Error('Missing archived WAL range')
  const names = manifest.entries
    .map((e) => e.name)
    .filter((name) => segment.test(name))
    .sort()
  for (const [i, name] of names.entries()) {
    if (name.slice(0, 8) !== first.slice(0, 8) || sequence(name) !== sequence(first) + i)
      throw new Error('Gap in WAL archive; keep previous snapshot and restore the missing segment')
  }
  if (names.at(-1) !== through) throw new Error('Incomplete WAL archive')
}
const object = /^[0-9a-f]{64}$/
export const baseOptions = [
  '-U',
  'private_admin',
  '-Fp',
  '-D',
  'base',
  '-X',
  'stream',
  '--manifest-checksums=SHA256',
  '--no-password'
]
const dataKey = (key, instance, generation) =>
  createHmac('sha256', key).update(`orca-physical-v1:${instance}:${generation}`).digest()
function sealManifest(key, manifest) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, iv)
  return Buffer.concat([
    iv,
    cipher.update(JSON.stringify(manifest)),
    cipher.final(),
    cipher.getAuthTag()
  ])
}
function openManifest(key, bytes) {
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  cipher.setAuthTag(bytes.subarray(-16))
  return JSON.parse(
    Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString()
  )
}
async function readSnapshot(dir, key, instance) {
  const generation = await readFile(join(dir, 'generation'), 'utf8')
  if (!/^[0-9a-f]{32}$/.test(generation)) throw new Error('invalid generation')
  const secret = dataKey(key, instance, generation)
  const manifest = openManifest(secret, await readFile(join(dir, 'snapshot.enc')))
  if (manifest.instance !== instance || manifest.generation !== generation || manifest.format !== 2)
    throw new Error('wrong snapshot')
  return { manifest, secret }
}
async function checkSnapshotFiles(dir, manifest) {
  validateChain(manifest)
  const names = new Set()
  const files = new Set()
  for (const { name, file, tag, digest, bytes } of manifest.entries) {
    const wal = segment.test(name)
    if (
      (!wal && name !== 'base.tar' && !object.test(name)) ||
      !/^[a-f0-9]{24}$/.test(file) ||
      !/^[a-f0-9]{32}$/.test(tag) ||
      !object.test(digest) ||
      (object.test(name) && digest !== name) ||
      names.has(name) ||
      files.has(file)
    )
      throw new Error('Invalid physical snapshot entry')
    names.add(name)
    files.add(file)
    const info = await lstat(join(dir, file + '.enc'))
    // Older format-2 manifests do not record byte lengths for objects or the base.
    if (
      !info.isFile() ||
      (wal && info.size !== 16777216) ||
      (name === 'base.tar' && !info.size) ||
      (bytes !== undefined && info.size !== bytes)
    )
      throw new Error('Incomplete snapshot file')
  }
  if (!names.has('base.tar')) throw new Error('Missing snapshot base')
}
export async function physicalHealth(dir, key, instance, walPosition, now = Date.now()) {
  const { manifest } = await readSnapshot(dir, key, instance)
  await checkSnapshotFiles(dir, manifest)
  const { cluster, current } = position(walPosition)
  const { through, created, updated } = manifest
  if (
    cluster !== manifest.cluster ||
    !current.startsWith(through.slice(0, 8)) ||
    current <= through
  )
    throw new Error('Snapshot does not match live cluster')
  if (
    ![created, updated].every(Number.isSafeInteger) ||
    created <= 0 ||
    created > updated ||
    updated > now
  )
    throw new Error('Invalid snapshot timestamps')
  return {
    baseAgeSeconds: Math.floor((now - created) / 1000),
    syncAgeSeconds: Math.floor((now - updated) / 1000),
    missingCompletedSegments: sequence(current) - sequence(through) - 1,
    through
  }
}
function meter(hash) {
  return new Transform({
    transform(chunk, _, done) {
      hash.update(chunk)
      done(null, chunk)
    }
  })
}
async function save(dir, secret, name, stream) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', secret, iv)
  cipher.setAAD(Buffer.from(name))
  const hash = createHash('sha256')
  const file = iv.toString('hex'),
    out = createWriteStream(join(dir, file + '.enc'), { flags: 'wx', mode: 0o600, flush: true })
  await pipeline(stream, meter(hash), cipher, out)
  if (segment.test(name) && out.bytesWritten !== 16777216) throw new Error('Incomplete WAL segment')
  const digest = hash.digest('hex')
  if (object.test(name) && digest !== name) throw new Error('corrupt immutable object')
  return { name, file, digest, bytes: out.bytesWritten, tag: cipher.getAuthTag().toString('hex') }
}
export async function physicalSnapshot({
  dir,
  instance,
  key,
  objects,
  base,
  walNames,
  walStream,
  walPosition
}) {
  if (base) await mkdir(dir, { mode: 0o700 })
  const lock = await open(join(dir, 'writer.lock'), 'wx', 0o600)
  try {
    let manifest, secret
    if (base) {
      const generation = randomBytes(16).toString('hex')
      await writeFile(join(dir, 'generation'), generation, { flag: 'wx', mode: 0o600, flush: true })
      secret = dataKey(key, instance, generation)
      const { cluster, current } = position(await walPosition())
      manifest = {
        format: 2,
        instance,
        generation,
        cluster,
        first: current,
        created: Date.now(),
        entries: []
      }
      await base(async (stream) =>
        manifest.entries.push(await save(dir, secret, 'base.tar', stream))
      )
    } else ({ manifest, secret } = await readSnapshot(dir, key, instance))
    const present = new Set(manifest.entries.map((e) => e.name))
    if (!present.has('base.tar')) throw new Error('missing base')
    const { cluster, current, last } = position(await walPosition())
    const timeline = manifest.first.slice(0, 8)
    if (
      cluster !== manifest.cluster ||
      !current.startsWith(timeline) ||
      current < manifest.first ||
      current <= manifest.through
    )
      throw new Error('Cluster changed or rewound; start a new generation')
    const names = (await walNames())
      .filter(
        (x) => segment.test(x) && x.startsWith(timeline) && x >= manifest.first && x < current
      )
      .sort()
    const archived =
      segment.test(last) && last.startsWith(timeline) && last >= manifest.first && last < current
        ? last
        : null
    manifest.through = [manifest.through, names.at(-1), archived].filter(Boolean).sort().at(-1)
    for (const name of names) {
      if (!present.has(name))
        await walStream(name, async (stream) =>
          manifest.entries.push(await save(dir, secret, name, stream))
        )
    }
    validateChain(manifest)
    for (const name of (await readdir(objects)).sort()) {
      if (!object.test(name) || present.has(name)) continue
      const path = join(objects, name)
      if (!(await lstat(path)).isFile()) throw new Error('invalid immutable object')
      manifest.entries.push(await save(dir, secret, name, createReadStream(path)))
    }
    await checkSnapshotFiles(dir, manifest)
    manifest.updated = Date.now()
    const tmp = join(dir, randomBytes(12).toString('hex') + '.pending')
    await writeFile(tmp, sealManifest(secret, manifest), { flag: 'wx', mode: 0o600, flush: true })
    await rename(tmp, join(dir, 'snapshot.enc'))
    return {
      through: manifest.through,
      count: manifest.entries.length,
      added: manifest.entries.length - present.size,
      updated: manifest.updated
    }
  } finally {
    await lock.close()
    await unlink(join(dir, 'writer.lock'))
  }
}
async function authenticateSnapshot(dir, instance, key, target) {
  const { manifest, secret } = await readSnapshot(dir, key, instance)
  await checkSnapshotFiles(dir, manifest)
  if (target !== undefined) {
    await mkdir(target, { mode: 0o700 })
    for (const name of ['objects', 'wal', 'data']) await mkdir(join(target, name), { mode: 0o700 })
  }
  for (const entry of manifest.entries) {
    const { file, tag, name, digest } = entry
    const folder = object.test(name)
      ? 'objects'
      : segment.test(name)
        ? 'wal'
        : name === 'base.tar'
          ? ''
          : null
    if (folder === null || !/^[0-9a-f]{24}$/.test(file) || !/^[0-9a-f]{32}$/.test(tag))
      throw new Error('invalid physical entry')
    const cipher = createDecipheriv('aes-256-gcm', secret, Buffer.from(file, 'hex'))
    cipher.setAAD(Buffer.from(name))
    cipher.setAuthTag(Buffer.from(tag, 'hex'))
    const hash = createHash('sha256')
    await pipeline(
      createReadStream(join(dir, file + '.enc')),
      cipher,
      meter(hash),
      target === undefined
        ? new Writable({
            write(_chunk, _encoding, done) {
              done()
            }
          })
        : createWriteStream(join(target, folder, name), { flags: 'wx', mode: 0o600 })
    )
    if (hash.digest('hex') !== digest || (folder === 'objects' && digest !== name))
      throw new Error('invalid snapshot digest')
  }
  return {
    through: manifest.through,
    created: manifest.created,
    updated: manifest.updated,
    count: manifest.entries.length
  }
}

export async function verifyPhysicalSnapshot(dir, instance, key) {
  return authenticateSnapshot(dir, instance, key)
}

export async function stagePhysical(dir, target, instance, key, verify = 'pg_verifybackup') {
  if (!target) throw new Error('New staging directory required')
  const summary = await authenticateSnapshot(dir, instance, key, target)
  const opts = { cwd: target, windowsHide: true, stdio: 'pipe' }
  execFileSync('tar', ['-xf', 'base.tar', '-C', 'data'], opts)
  execFileSync(verify, ['-e', 'data'], opts)
  return summary
}
