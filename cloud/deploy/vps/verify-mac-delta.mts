import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync, unzipSync } from 'fflate'

const require = createRequire(import.meta.url)
const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap.js')
const { AppUpdater } = require('electron-updater/out/AppUpdater')
const name = (version) => `private-${version}-mac.zip`

export async function addMacAssets(root, entry) {
  const file = name(entry.version)
  const zip = zipSync(
    {
      'Synthetic.app/Contents/Resources/static.bin': Uint8Array.from(
        { length: 256 * 1024 },
        (_, i) => i % 251
      ),
      'Synthetic.app/Contents/Resources/version.txt': Buffer.from(entry.version)
    },
    { level: 0, mtime: new Date(2025, 0, 1) }
  )
  const dest = join(root, file)
  writeFileSync(dest, zip)
  const { sha512, size } = await buildBlockMap(dest, 'gzip', dest + '.blockmap')
  assert.equal(size, zip.length)
  writeFileSync(
    join(root, 'latest-mac.yml'),
    JSON.stringify({ version: entry.version, files: [{ url: file, size, sha512 }] })
  )
  entry.files.push(file, file + '.blockmap', 'latest-mac.yml')
}

export async function verifyMacDownload({ app, origin, dir, executor, ranges, sender }) {
  const provider = app.createClient(
    app.getGenericUpdateFeedOptions(origin + '/releases/stable'),
    {},
    { platform: 'darwin', executor }
  )
  const info = await provider.getLatestVersion()
  const [file] = provider.resolveFiles(info)
  assert.equal(file.info.url, name('1.2.3'))
  const cacheDir = join(dir, 'mac-cache')
  mkdirSync(cacheDir)
  const old = join(dir, 'v1.2.2', name('1.2.2'))
  copyFileSync(old, join(cacheDir, 'update.zip'))
  const target = join(cacheDir, 'reconstructed.zip')
  const expected = readFileSync(join(dir, 'v1.2.3', name('1.2.3')))
  const updater = {
    app: { version: '1.2.2' },
    httpExecutor: executor,
    downloadedUpdateHelper: { cacheDir, cacheDirForPendingUpdate: join(cacheDir, 'pending') },
    _logger: { info() {}, warn() {}, error() {}, debug() {} },
    listenerCount: () => 0,
    _testOnlyOptions: { isUseDifferentialDownload: true }
  }
  const maps = []
  app.setMainHttpClient({
    proxySession: () => null,
    fetch: async (url, opts) => {
      maps.push(url)
      return sender(url, opts)
    }
  })
  try {
    for (const cached of [false, true]) {
      if (cached) copyFileSync(old + '.blockmap', join(cacheDir, 'current.blockmap'))
      const output = cached ? target + '.cached' : target
      const full = await AppUpdater.prototype.differentialDownloadInstaller.call(
        updater,
        file,
        { updateInfoAndProvider: { provider, info }, requestHeaders: {} },
        output,
        provider,
        'update.zip'
      )
      assert.equal(full, false)
      assert.deepEqual(maps.splice(0), [
        file.url.href + '.blockmap',
        ...(cached ? [] : [origin + '/releases/v1.2.2/' + name('1.2.2') + '.blockmap'])
      ])
      const result = readFileSync(output)
      assert(result.equals(expected))
      assert.equal(
        Buffer.from(unzipSync(result)['Synthetic.app/Contents/Resources/version.txt']).toString(),
        '1.2.3'
      )
      const count = ranges.splice(0).reduce((total, range) => {
        const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range)
        return total + Number(end) - Number(start) + 1
      }, 0)
      assert(count > 0 && count < expected.length)
      console.log(
        `OK: mac ZIP / builder blockmap / cached base=${cached} / reconstructed from ${count} of ${expected.length} bytes`
      )
    }
  } finally {
    app.setMainHttpClient({ fetch: sender, proxySession: () => null })
  }
}
