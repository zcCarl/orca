import { createHash, verify, randomUUID } from 'node:crypto'
import {
  lstatSync,
  readFileSync,
  renameSync,
  writeFileSync,
  copyFileSync,
  constants,
  mkdirSync,
  existsSync,
  createReadStream,
  unlinkSync,
  rmdirSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileInstance } from './client.mjs'
async function check(path, file) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size !== file.size) throw new Error('Release size mismatch')
  const hash = createHash('sha256')
  for await (const data of createReadStream(path)) hash.update(data)
  if (hash.digest('hex') !== file.sha256) throw new Error('Release checksum mismatch')
}
function index(folder, root) {
  const raw = readFileSync(join(folder, 'active.json'), 'utf8')
  const { payload, signature } = JSON.parse(raw)
  const bytes = Buffer.from(payload, 'base64url')
  if (!verify(null, bytes, root.releaseKey, Buffer.from(signature, 'base64url')))
    throw new Error('Bad release signature')
  const doc = JSON.parse(bytes.toString())
  if (
    doc.instanceId !== root.instanceId ||
    doc.mobileId !== root.mobileId ||
    doc.origin !== root.origins.distribution ||
    doc.schema !== 1 ||
    !Number.isSafeInteger(doc.revision)
  )
    throw new Error('Wrong release identity')
  return { raw, doc }
}
export async function activateRelease(root, stage, dir) {
  const { raw, doc } = index(stage, root)
  if (!Number.isSafeInteger(doc.expiresAt) || doc.expiresAt <= Date.now())
    throw new Error('Expired release index')
  const tags = join(dir, 'tags')
  const tagHashes = new Map()
  function record(items) {
    for (const item of items) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,175}$/.test(item.tag))
        throw new Error('Invalid release tag')
      const path = join(tags, createHash('sha256').update(item.tag).digest('hex'))
      const hash = createHash('sha256').update(JSON.stringify(item)).digest('hex')
      const previous = tagHashes.get(path) ?? (existsSync(path) ? readFileSync(path, 'utf8') : null)
      if (previous && previous !== hash) throw new Error('Tags are immutable')
      tagHashes.set(path, hash)
    }
  }
  const lock = join(dir, '.activating'),
    target = join(dir, 'active.json'),
    objects = join(dir, 'objects')
  mkdirSync(lock, { mode: 0o700 })
  try {
    mkdirSync(tags, { recursive: true, mode: 0o700 })
    if (!lstatSync(tags).isDirectory()) throw new Error('Invalid tags directory')
    if (existsSync(target)) {
      const previous = index(dir, root).doc
      if (previous.revision >= doc.revision) throw new Error('Refusing rollback')
      record(previous.releases)
    }
    record(doc.releases)
    mkdirSync(objects, { recursive: true, mode: 0o700 })
    if (!lstatSync(objects).isDirectory()) throw new Error('Invalid release volume')
    for (const entry of doc.releases)
      for (const file of entry.files) {
        if (!/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('Invalid object digest')
        const dest = join(objects, file.sha256)
        if (existsSync(dest)) {
          await check(dest, file)
          continue
        }
        const tmp = join(lock, randomUUID())
        try {
          copyFileSync(join(stage, 'objects', file.sha256), tmp, constants.COPYFILE_EXCL)
          await check(tmp, file)
          renameSync(tmp, dest)
        } finally {
          if (existsSync(tmp)) unlinkSync(tmp)
        }
      }
    for (const [path, hash] of tagHashes)
      if (!existsSync(path)) writeFileSync(path, hash, { flag: 'wx', flush: true, mode: 0o600 })
    const tmp = join(lock, 'active.json')
    writeFileSync(tmp, raw, { flag: 'wx', flush: true, mode: 0o600 })
    renameSync(tmp, target)
  } finally {
    const pending = join(lock, 'active.json')
    if (existsSync(pending)) unlinkSync(pending)
    rmdirSync(lock)
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , dir, pin, appId, stage] = process.argv
  if (!stage)
    throw new Error(
      'node activate-release.mjs <instance-dir> <fingerprint> <app.id> <signed-staging-dir>'
    )
  await activateRelease(
    compileInstance(join(dir, 'public'), pin, appId),
    stage,
    join(dir, 'releases')
  )
  console.log('Index activated on disk. Recreate API to load the signed snapshot.')
}
