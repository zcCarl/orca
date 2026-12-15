import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { gzipSync, deflateRawSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { blockChecksum } from './release.mjs'
import { addMacAssets, verifyMacDownload } from './verify-mac-delta.mts'

const old = 'synthetic previous version'
const shared = 'synthetic '.length
const hash = (bytes) => createHash('sha512').update(bytes).digest('base64')
function map(bytes, compress = gzipSync) {
  const parts = [bytes.slice(0, shared), bytes.slice(shared)]
  return compress(
    JSON.stringify({
      version: '2',
      files: [
        {
          name: 'file',
          offset: 0,
          sizes: parts.map((p) => p.length),
          checksums: parts.map((p) => blockChecksum(Buffer.from(p)))
        }
      ]
    })
  )
}
function image(bytes) {
  const blocks = map(bytes, deflateRawSync)
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(blocks.length)
  return { bytes: Buffer.concat([Buffer.from(bytes), blocks, tail]), blockMapSize: blocks.length }
}
const arch = process.env.TEST_UPDATER_ARCH || process.arch
const linuxManifest = `latest-linux${arch === 'x64' ? '' : '-' + arch}.yml`
const imageName = 'private.AppImage'
export async function verifyImageReview(dir, review) {
  const sidecar = join(dir, 'v1.2.3', 'private.exe.blockmap')
  const good = readFileSync(sidecar)
  const changed = readFileSync(join(dir, 'v1.2.3', 'private.exe'))
  changed[0] ^= 1
  try {
    writeFileSync(sidecar, map(changed))
    await assert.rejects(review(), /Blockmap checksum mismatch/)
  } finally {
    writeFileSync(sidecar, good)
  }
  const path = join(dir, 'v1.2.3', linuxManifest)
  const original = readFileSync(path)
  const invalid = JSON.parse(original)
  invalid.files[0].blockMapSize -= 1
  try {
    writeFileSync(path, JSON.stringify(invalid))
    await assert.rejects(review(), /AppImage footer mismatch/)
  } finally {
    writeFileSync(path, original)
  }
}
export async function differentialAssets(dir, entries, data) {
  const previous = join(dir, 'v1.2.2')
  mkdirSync(previous)
  writeFileSync(join(previous, 'private.exe'), old)
  writeFileSync(join(previous, 'private.exe.blockmap'), map(old))
  writeFileSync(
    join(previous, 'latest.yml'),
    JSON.stringify({
      version: '1.2.2',
      files: [{ url: 'private.exe', sha512: hash(old), size: old.length }]
    })
  )
  entries.push({
    channel: 'stable',
    version: '1.2.2',
    publishedAt: entries[0].publishedAt - 1000,
    files: ['private.exe', 'latest.yml', 'private.exe.blockmap']
  })
  writeFileSync(join(dir, 'v1.2.3', 'private.exe.blockmap'), map(data))
  entries[0].files.push('private.exe.blockmap')
  for (const entry of [entries[0], entries.at(-1)]) {
    const latest = entry === entries[0]
    const { bytes, blockMapSize } = image(latest ? data : old)
    const root = join(dir, 'v' + entry.version)
    const file = {
      url: imageName,
      sha512: hash(bytes),
      size: bytes.length,
      ...(latest ? { blockMapSize } : {})
    }
    writeFileSync(join(root, imageName), bytes)
    writeFileSync(
      join(root, linuxManifest),
      JSON.stringify({ version: entry.version, files: [file] })
    )
    entry.files.push(imageName, linuxManifest)
    await addMacAssets(root, entry)
  }
}

async function verifyImage({ app, origin, dir, data, executor, ranges }) {
  const { AppImageUpdater } = createRequire(import.meta.url)('electron-updater/out/AppImageUpdater')
  const updater = {
    disableDifferentialDownload: true,
    allowDowngrade: false,
    httpExecutor: executor,
    listenerCount: () => 0,
    _logger: {
      info() {},
      debug() {},
      warn() {},
      error(message) {
        throw new Error(message)
      }
    }
  }
  const feed = (tag) =>
    app.createClient(app.getGenericUpdateFeedOptions(origin + '/releases/' + tag), updater, {
      platform: 'linux',
      executor
    })
  const provider = feed('stable')
  const info = await provider.getLatestVersion()
  assert.equal(updater.disableDifferentialDownload, false)
  const [file] = provider.resolveFiles(info)
  const previous = join(dir, 'v1.2.2', imageName)
  const target = join(dir, 'delta-cache', 'assembled.AppImage')
  const expected = readFileSync(join(dir, 'v1.2.3', imageName))
  assert.equal(file.info.blockMapSize, expected.length - data.length - 4)
  const result = await AppImageUpdater.prototype.downloadDifferential.call(
    updater,
    file,
    previous,
    target,
    provider,
    { requestHeaders: {} }
  )
  assert.equal(result, false)
  assert.deepEqual(ranges, [
    `bytes=${data.length}-${expected.length - 1}`,
    `bytes=${shared}-${data.length - 1}`
  ])
  assert(readFileSync(target).equals(expected))
  await feed('v1.2.2').getLatestVersion()
  assert.equal(updater.disableDifferentialDownload, true)
  updater.allowDowngrade = true
  await provider.getLatestVersion()
  assert.equal(updater.disableDifferentialDownload, true)
  console.log(
    'OK: AppImage footer preflight / signed blockMapSize / metadata and delta ranges / SHA512 reconstruction / legacy and pinned full download'
  )
}

export async function verifyDifferential({ app, origin, sender, base, dir, data }) {
  const { AppUpdater } = createRequire(import.meta.url)('electron-updater/out/AppUpdater')
  const ranges = []
  let expectedName = 'private.exe'
  const maps = []
  const executor = {
    downloadToBuffer: async () => assert.fail('unverified buffer access'),
    createRequest(options, callback) {
      const url = new URL(options.path, options.protocol + '//' + options.hostname)
      assert.equal(url.href, origin + '/releases/v1.2.3/' + expectedName)
      assert(app.allowedInstallerRequest(url.href))
      const range = new Headers(options.headers).get('range')
      ranges.push(range)
      return request(base + url.pathname, { headers: { range } }, callback)
    },
    addErrorAndTimeoutHandlers(req, reject) {
      req.on('error', reject)
    }
  }
  const provider = app.createClient(
    app.getGenericUpdateFeedOptions(origin + '/releases/stable'),
    {},
    { platform: 'win32', executor }
  )
  const info = await provider.getLatestVersion()
  const [file] = provider.resolveFiles(info)
  const cacheDir = join(dir, 'delta-cache')
  mkdirSync(cacheDir)
  writeFileSync(join(cacheDir, 'old.exe'), old)
  const target = join(cacheDir, 'result.exe')
  const updater = {
    app: { version: '1.2.2' },
    httpExecutor: executor,
    downloadedUpdateHelper: { cacheDir, cacheDirForPendingUpdate: join(cacheDir, 'pending') },
    _logger: { info() {}, warn() {}, error() {}, debug() {} },
    listenerCount: () => 0,
    _testOnlyOptions: { isUseDifferentialDownload: true }
  }
  const download = () =>
    AppUpdater.prototype.differentialDownloadInstaller.call(
      updater,
      file,
      { updateInfoAndProvider: { provider, info }, requestHeaders: {} },
      target,
      provider,
      'old.exe'
    )
  let corrupt = false
  app.setMainHttpClient({
    proxySession: () => null,
    fetch: async (url, opts) => {
      maps.push(url)
      assert.equal(opts.credentials, 'omit')
      const response = await sender(url, opts)
      if (!corrupt) return response
      const bytes = new Uint8Array(await response.arrayBuffer())
      bytes[0] ^= 1
      return new Response(bytes)
    }
  })
  try {
    assert.throws(
      () => provider.getBlockMapFiles(new URL(file.url.href), '1.2.2', '1.2.3'),
      /unverified_blockmap_plan/
    )
    assert.throws(
      () => provider.getBlockMapFiles(file.url, '1.2.4-rc.1', '1.2.3'),
      /missing_blockmap_base/
    )
    assert.equal(await download(), false)
    assert.deepEqual(maps, [
      file.url.href + '.blockmap',
      origin + '/releases/v1.2.2/private.exe.blockmap'
    ])
    assert.deepEqual(ranges, [`bytes=${shared}-${data.length - 1}`])
    assert.equal(readFileSync(target, 'utf8'), data)
    corrupt = true
    await assert.rejects(download(), /blockmap_digest_mismatch/)
    updater._testOnlyOptions = null
    assert.equal(await download(), true)
    const { NsisUpdater } = createRequire(import.meta.url)('electron-updater/out/NsisUpdater')
    const fallback = join(cacheDir, 'fallback.exe')
    const fullDownloads = []
    const signatureBoundary = new Error('Synthetic installer reached platform signature step')
    executor.download = async (url, destination, options) => {
      assert.equal(destination, fallback)
      assert.equal(url.href, file.url.href)
      assert(app.allowedInstallerRequest(url.href))
      const response = await sender(url.href, {
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(5000)
      })
      assert.equal(response.status, 200)
      const bytes = Buffer.from(await response.arrayBuffer())
      assert.equal(bytes.length, file.info.size)
      assert.equal(hash(bytes), options.sha512)
      writeFileSync(destination, bytes, { flag: 'wx' })
      fullDownloads.push(url.href)
      return destination
    }
    const runner = {
      ...updater,
      differentialDownloadInstaller: AppUpdater.prototype.differentialDownloadInstaller,
      executeDownload({ fileInfo, task }) {
        return task(fallback, { sha512: fileInfo.info.sha512 })
      },
      verifySignature(path) {
        assert.equal(path, fallback)
        assert.equal(readFileSync(path, 'utf8'), data)
        throw signatureBoundary
      }
    }
    const before = maps.length
    await assert.rejects(
      NsisUpdater.prototype.doDownloadUpdate.call(runner, {
        updateInfoAndProvider: { provider, info },
        requestHeaders: {},
        disableDifferentialDownload: false
      }),
      (error) => error === signatureBoundary
    )
    assert.deepEqual(maps.slice(before), [file.url.href + '.blockmap'])
    assert.deepEqual(fullDownloads, [file.url.href])
    assert.equal(ranges.length, 1)
    console.log(
      'OK: signed installer maps / real differential reconstruction and SHA512 / one changed byte range / corrupt map full-download fallback'
    )
  } finally {
    app.setMainHttpClient({ fetch: sender, proxySession: () => null })
  }
  ranges.length = 0
  expectedName = imageName
  await verifyImage({ app, origin, dir, data, executor, ranges })
  ranges.length = 0
  expectedName = 'private-1.2.3-mac.zip'
  await verifyMacDownload({ app, origin, dir, executor, ranges, sender })
}
