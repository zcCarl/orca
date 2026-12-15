import { createHash, sign, verify } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  constants,
  renameSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { open } from 'node:fs/promises'
import { gunzipSync, inflateRawSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { compileInstance } from './client.mjs'

const namePattern = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,175}$/
const channels = ['stable', 'rc', 'hourly', 'adhoc', 'android', 'ios', 'resources']
async function inspect(path, name) {
  const stat = lstatSync(path)
  if (
    !stat.isFile() ||
    !stat.size ||
    stat.size > 8 * 1024 ** 3 ||
    !namePattern.test(name) ||
    /\.(?:env|key|p8|pem|pfx|jks|sqlite|log|mobileprovision)$/i.test(name)
  )
    throw new Error('Refusing invalid release asset')
  const sha = createHash('sha256'),
    wide = createHash('sha512')
  for await (const chunk of createReadStream(path)) {
    sha.update(chunk)
    wide.update(chunk)
  }
  return { name, size: stat.size, sha256: sha.digest('hex'), sha512: wide.digest('base64') }
}
async function checkAppImage(path, size, blockMapSize) {
  if (
    !Number.isSafeInteger(blockMapSize) ||
    blockMapSize < 1 ||
    blockMapSize > 8 * 1024 ** 2 ||
    blockMapSize + 4 >= size
  ) {
    throw new Error('Invalid AppImage blockMapSize')
  }
  const bytes = Buffer.alloc(blockMapSize + 4)
  const offset = size - bytes.length
  const handle = await open(path, 'r')
  try {
    let pos = 0
    while (pos < bytes.length) {
      const { bytesRead } = await handle.read(bytes, pos, bytes.length - pos, offset + pos)
      if (!bytesRead) throw new Error('Truncated AppImage blockmap')
      pos += bytesRead
    }
  } finally {
    await handle.close()
  }
  if (bytes.readUInt32BE(blockMapSize) !== blockMapSize) throw new Error('AppImage footer mismatch')
  const decoded = inflateRawSync(bytes.subarray(0, blockMapSize), {
    maxOutputLength: 32 * 1024 ** 2
  })
  await verifyBlocks(path, offset, decoded)
}

// Use the exact hash implementation pinned by the desktop packager.
let blake2b
export function blockChecksum(bytes) {
  if (!blake2b) {
    const builder = createRequire(import.meta.url).resolve(
      'app-builder-lib/out/targets/blockmap/blockmap.js'
    )
    blake2b = createRequire(builder)('@noble/hashes/blake2.js').blake2b
  }
  return Buffer.from(blake2b(bytes, { dkLen: 18 })).toString('base64')
}

async function verifyBlocks(path, size, decoded) {
  const map = JSON.parse(decoded.toString('utf8'))
  if (map?.version !== '2' || !Array.isArray(map.files) || !map.files.length)
    throw new Error('Invalid blockmap')
  let end = 0
  const stream = createReadStream(path, { end: size - 1, highWaterMark: 1024 * 1024 })
  const chunks = stream[Symbol.asyncIterator]()
  let bytes = Buffer.alloc(0)
  try {
    for (const file of map.files) {
      if (
        file?.offset !== end ||
        !Array.isArray(file.sizes) ||
        !file.sizes.length ||
        !Array.isArray(file.checksums) ||
        file.sizes.length !== file.checksums.length
      ) {
        throw new Error('Invalid blockmap layout')
      }
      for (const [i, length] of file.sizes.entries()) {
        if (
          !Number.isSafeInteger(length) ||
          length <= 0 ||
          typeof file.checksums[i] !== 'string' ||
          !file.checksums[i] ||
          length > 1024 * 1024 ||
          end + length > size
        ) {
          throw new Error('Invalid blockmap length or checksum')
        }
        while (bytes.length < length) {
          const next = await chunks.next()
          if (next.done) throw new Error('Truncated blockmap target')
          bytes = bytes.length ? Buffer.concat([bytes, next.value]) : next.value
        }
        if (blockChecksum(bytes.subarray(0, length)) !== file.checksums[i])
          throw new Error('Blockmap checksum mismatch')
        bytes = bytes.subarray(length)
        end += length
      }
    }
    if (end !== size) throw new Error('Blockmap coverage mismatch')
  } finally {
    await chunks.return()
    stream.destroy()
  }
}

async function checkSidecar(folder, release, asset) {
  const filename = asset.name.slice(0, -'.blockmap'.length)
  const target = release.files.find((file) => file.name === filename)
  if (!target || asset.size > 8 * 1024 ** 2) throw new Error('Orphan or oversized blockmap')
  const raw = readFileSync(join(folder, asset.name))
  if (createHash('sha256').update(raw).digest('hex') !== asset.sha256)
    throw new Error('Blockmap changed during review')
  await verifyBlocks(
    join(folder, filename),
    target.size,
    gunzipSync(raw, { maxOutputLength: 32 * 1024 ** 2 })
  )
}
async function checkManifest(path, release) {
  const data = parse(readFileSync(path, 'utf8'), { maxAliasCount: 0 })
  if (
    data?.version !== release.version ||
    !Array.isArray(data.files) ||
    !data.files.length ||
    data.packages
  )
    throw new Error('Invalid update manifest')
  for (const entry of [
    ...data.files,
    ...(data.path ? [{ url: data.path, sha512: data.sha512 }] : [])
  ]) {
    const file = release.files.find((f) => f.name === entry.url)
    if (
      !file ||
      file.sha512 !== entry.sha512 ||
      (entry.size !== undefined && file.size !== entry.size)
    )
      throw new Error('Installer absent or digest mismatch')
    if (/\.appimage$/i.test(file.name) && entry.blockMapSize !== undefined) {
      await checkAppImage(join(dirname(path), file.name), file.size, entry.blockMapSize)
    }
  }
}
function checkVersion(item) {
  const { channel, version } = item
  if (!channels.includes(channel) || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version))
    throw new Error('Invalid channel or version')
  const inferred = version.includes('-hourly.')
    ? 'hourly'
    : version.includes('-adhoc.')
      ? 'adhoc'
      : version.includes('-')
        ? 'rc'
        : 'stable'
  if (
    ['android', 'ios', 'resources'].includes(channel) ? inferred !== 'stable' : channel !== inferred
  )
    throw new Error('Channel does not match version')
  if (channel === 'android' && item.files.filter((x) => x.name.endsWith('.apk')).length !== 1)
    throw new Error('Expected exactly one APK')
  if (
    channel === 'ios' &&
    (!/^https:\/\/(?:apps\.apple\.com\/(?:[a-z]{2}\/)?app\/(?:[a-z0-9-]+\/)?id[0-9]+|testflight\.apple\.com\/join\/[A-Za-z0-9]+)$/.test(
      item.store ?? ''
    ) ||
      item.store.endsWith('id6766130217'))
  )
    throw new Error('Provide your own Apple distribution URL')
  if (channel !== 'ios' && !item.files.length) throw new Error('Empty release')
}
function readJSON(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}
export async function reviewRelease(directory, plan, publicDir, pin, mobileId) {
  const root = compileInstance(publicDir, pin, mobileId)
  const { revision, expiresAt, entries } = plan
  if (
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= Date.now() ||
    !Array.isArray(entries) ||
    !entries.length
  )
    throw new Error('Invalid release plan')
  const tags = new Set(),
    releases = []
  for (const { channel, version, files, store, publishedAt } of entries) {
    const tag =
      (['android', 'ios', 'resources'].includes(channel) ? channel + '-' : '') + 'v' + version
    if (
      !namePattern.test(tag) ||
      tags.has(tag) ||
      !Number.isSafeInteger(publishedAt) ||
      publishedAt < 1 ||
      publishedAt > Date.now() ||
      !Array.isArray(files) ||
      new Set(files).size !== files.length
    )
      throw new Error('Invalid or duplicate release')
    tags.add(tag)
    const release = {
      channel,
      version,
      tag,
      publishedAt,
      files: [],
      ...(channel === 'ios' ? { store } : {})
    }
    for (const file of files) {
      if (!namePattern.test(file) || !lstatSync(join(directory, tag)).isDirectory())
        throw new Error('Unsafe asset path')
      release.files.push(await inspect(join(directory, tag, file), file))
    }
    checkVersion(release)
    for (const asset of release.files) {
      if (asset.name.endsWith('.blockmap')) await checkSidecar(join(directory, tag), release, asset)
    }
    for (const file of files)
      if (file.endsWith('.yml')) await checkManifest(join(directory, tag, file), release)
    releases.push(release)
  }
  const document = {
    schema: 1,
    instanceId: root.instanceId,
    origin: root.origins.distribution,
    mobileId,
    revision,
    expiresAt,
    releases
  }
  return {
    document,
    review: createHash('sha256').update(JSON.stringify(document)).digest('hex'),
    releaseKey: root.releaseKey
  }
}
export async function stageReviewed(directory, reviewed, approval, keyPath, output) {
  const { document, review, releaseKey } = reviewed
  const bytes = Buffer.from(JSON.stringify(document))
  if (
    approval !== review ||
    approval !== createHash('sha256').update(bytes).digest('hex') ||
    bytes.length > 1500000
  )
    throw new Error('Review the exact release plan before signing')
  const signature = sign(null, bytes, readFileSync(keyPath))
  if (!verify(null, bytes, releaseKey, signature)) throw new Error('Wrong release signer')
  if (existsSync(output)) throw new Error('Choose a new staging directory')
  mkdirSync(output, { mode: 0o700 })
  mkdirSync(join(output, 'objects'), { mode: 0o700 })
  for (const release of document.releases)
    for (const file of release.files) {
      const target = join(output, 'objects', file.sha256)
      if (existsSync(target)) continue
      copyFileSync(join(directory, release.tag, file.name), target, constants.COPYFILE_EXCL)
      if ((await inspect(target, file.name)).sha256 !== file.sha256)
        throw new Error('Asset changed after review')
    }
  const tmp = join(output, 'index.pending')
  writeFileSync(
    tmp,
    JSON.stringify({
      payload: bytes.toString('base64url'),
      signature: signature.toString('base64url')
    }),
    { flag: 'wx', flush: true }
  )
  renameSync(tmp, join(output, 'active.json'))
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , assets, plan, publicDir, pin, appId, approval, key, output] = process.argv
  if (!appId)
    throw new Error(
      'node release.mjs <assets> <plan.json> <public> <pin> <app.id> [review-digest offline/release.key new-staging-dir]'
    )
  const reviewed = await reviewRelease(assets, readJSON(plan), publicDir, pin, appId)
  if (!approval)
    console.log(JSON.stringify(reviewed.document, null, 2), '\nReview SHA256:', reviewed.review)
  else {
    await stageReviewed(assets, reviewed, approval, key, output)
    console.log('Signed staging directory only; nothing published.')
  }
}
