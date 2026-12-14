import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, writeFile, lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { spawn } from 'node:child_process'

export const databases = ['orca_api', 'orca_relay', 'orca_push']
export async function streamCommand(command, args, options, connect) {
  const p = spawn(command, args, {
    ...options,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore']
  })
  const done = new Promise((ok, fail) => {
    p.once('error', fail)
    p.once('exit', (code) => (code === 0 ? ok() : fail(Error('database command failed'))))
  })
  try {
    await Promise.all([done, connect(p)])
  } catch (error) {
    p.kill()
    throw error
  }
}
export async function backup(target, instance, key, objects, dump) {
  await mkdir(target, { mode: 0o700 })
  const manifest = { version: 1, instance, started: new Date().toISOString(), entries: [] }
  async function save(name, source) {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(instance + ':' + name))
    const out = createWriteStream(join(target, name + '.enc'), { flags: 'wx', mode: 0o600 })
    await pipeline(source, cipher, out)
    return { name, iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex') }
  }
  for (const db of databases)
    await dump(db, async (stream) => manifest.entries.push(await save(db, stream)))
  for (const name of (await readdir(objects)).sort()) {
    if (!/^[a-f0-9]{64}$/.test(name)) continue
    const path = join(objects, name)
    if (!(await lstat(path)).isFile()) throw new Error('invalid storage object')
    const body = await readFile(path)
    if (createHash('sha256').update(body).digest('hex') !== name)
      throw new Error('storage corruption')
    manifest.entries.push(await save(name, Readable.from([body])))
  }
  const header = await save('manifest', Readable.from([JSON.stringify(manifest)]))
  await writeFile(join(target, 'complete.json'), JSON.stringify(header), {
    flag: 'wx',
    mode: 0o600
  })
  return manifest.entries.length
}
async function decrypt(folder, key, instance, entry, destination) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(entry.iv, 'hex'))
  decipher.setAAD(Buffer.from(instance + ':' + entry.name))
  decipher.setAuthTag(Buffer.from(entry.tag, 'hex'))
  await pipeline(
    createReadStream(join(folder, entry.name + '.enc')),
    decipher,
    createWriteStream(destination, { flags: 'wx', mode: 0o600 })
  )
}
// Verify every authentication tag before passing even the first dump to pg_restore.
export async function unpack(folder, target, instance, key) {
  if (resolve(folder) === resolve(target)) throw new Error('new destination required')
  await mkdir(target, { mode: 0o700 })
  const header = JSON.parse(await readFile(join(folder, 'complete.json'), 'utf8'))
  if (header.name !== 'manifest') throw new Error('incomplete backup')
  const path = join(target, 'manifest.json')
  await decrypt(folder, key, instance, header, path)
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  if (manifest.version !== 1 || manifest.instance !== instance) throw new Error('wrong instance')
  const found = new Set()
  await mkdir(join(target, 'objects'), { mode: 0o700 })
  for (const entry of manifest.entries) {
    const db = databases.includes(entry.name)
    if (!db && !/^[a-f0-9]{64}$/.test(entry.name)) throw new Error('invalid object')
    const file = join(target, db ? '' : 'objects', entry.name)
    await decrypt(folder, key, instance, entry, file)
    if (db) found.add(entry.name)
    else if (
      createHash('sha256')
        .update(await readFile(file))
        .digest('hex') !== entry.name
    )
      throw new Error('object verification failed')
  }
  if (found.size !== databases.length) throw new Error('missing database')
  return manifest.entries.length
}
