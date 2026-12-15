import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, isAbsolute, sep } from 'node:path'
import { preparePinnedNodeDir } from '../../../config/scripts/orcad-distribution/prebuilds/pinned-node-downloads.mjs'
import {
  parseWatcherLockfile,
  verifyWatcherArchive,
  watcherPackageIdentity
} from '../../../config/scripts/orcad-distribution/server-bundle/orcad-watcher-package.mjs'
import { readPinnedBunVersion } from '../../../config/scripts/tool-invocation/pinned-bun-executable.mjs'
import {
  NODE_RUNTIME_PIN,
  isWindowsServerTarget
} from '../../../src/shared/node-runtime/node-runtime-pin.ts'

function within(directory, file) {
  const path = realpathSync(file)
  const rel = relative(realpathSync(directory), path)
  if (isAbsolute(rel) || rel.startsWith('..' + sep) || !lstatSync(path).isFile()) {
    throw new Error(`Expected local build input: ${file}`)
  }
  return path
}

export async function prepareOfflineInputs(cwd, target, source) {
  const out = join(cwd, 'out')
  const cacheDir = join(out, 'node-runtime-cache')
  const { headers, windowsImportLibs, version } = NODE_RUNTIME_PIN
  const require = createRequire(join(cwd, 'package.json'))
  const watcher = require('@parcel/watcher/package.json').version
  const lock = parseWatcherLockfile(readFileSync(join(cwd, 'pnpm-lock.yaml'), 'utf8'))
  const { integrity } = watcherPackageIdentity(target, watcher, lock)
  const inputs = new Map([[join('node-runtime-cache', headers.file), headers.sha256]])
  if (isWindowsServerTarget(target)) {
    const lib = windowsImportLibs[target]
    inputs.set(
      join('node-runtime-cache', `node-v${version}-${lib.file.replace('/', '-')}`),
      lib.sha256
    )
  }
  inputs.set(join('.orcad-watchers', watcher, target, 'package.tgz'), null)
  for (const [file, sha] of inputs) {
    const input = join(realpathSync(source), file)
    if (realpathSync(input) !== input || !lstatSync(input).isFile())
      throw new Error(`Unexpected offline cache link: ${file}`)
    const data = readFileSync(input)
    if (!sha) verifyWatcherArchive(data, integrity)
    else if (createHash('sha256').update(data).digest('hex') !== sha)
      throw new Error(`Invalid offline Node input: ${file}`)
    const output = join(out, file)
    mkdirSync(dirname(output), { recursive: true })
    writeFileSync(output, data, { flag: 'wx' })
  }
  const workDir = join(mkdtempSync(join(cacheDir, 'gyp-')), 'headers')
  return preparePinnedNodeDir({ target, cacheDir, workDir })
}

// Bun's postinstall downloads a fallback when its optional platform package is unavailable.
export function installLocalBun(cwd, target, env) {
  const require = createRequire(join(cwd, 'package.json'))
  const root = join(cwd, 'node_modules')
  const manifest = within(root, require.resolve('bun/package.json'))
  const pinned = readPinnedBunVersion(cwd)
  const platform = target
    .replace('win32-', 'windows-')
    .replace('-arm64', '-aarch64')
    .replace('-glibc', '')
  const exe = isWindowsServerTarget(target) ? 'bun.exe' : 'bun'
  const name = `@oven/bun-${platform}`
  const bun = createRequire(manifest)
  const binary = within(root, bun.resolve(`${name}/bin/${exe}`))
  const options = { cwd, env, windowsHide: true, encoding: 'utf8' }
  if (
    bun(`${name}/package.json`).version !== pinned ||
    execFileSync(binary, ['--version'], options).trim() !== pinned
  ) {
    throw new Error(`Expected cached Bun ${pinned}`)
  }
  for (const file of ['bun.exe', 'bunx.exe']) {
    const path = join(dirname(manifest), 'bin', file)
    if (within(root, path) !== path || lstatSync(path).nlink !== 1)
      throw new Error(`Expected isolated Bun shim: ${file}`)
    copyFileSync(binary, path)
  }
}
