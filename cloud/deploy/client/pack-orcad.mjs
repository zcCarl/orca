import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { create, extract } from 'tar'
import { computeOrcadFullVersion } from '../../../config/scripts/orcad-distribution/server-bundle/orcad-artifact-version.mjs'
import { orcadAgentBrowserNativeName } from '../../../src/shared/remote-runtime/orcad-distribution/orcad-agent-browser-name.ts'
import {
  orcadArtifactFilenames,
  orcadMobileWebAssetFilenames,
  ORCAD_MOBILE_WEB_MANIFEST,
  orcadNodeRuntimeExecutable
} from '../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'

const args = process.argv.slice(2)
if (args.length !== 5 || !args[4].endsWith('.tgz'))
  throw new Error(
    'node pack-orcad.mjs <public-dir> <fingerprint> <app.id> <build-directory> <new.tgz>'
  )
const output = resolve(args[4])
if (existsSync(output) || existsSync(output + '.sha256')) throw new Error('Choose a new archive')
const receipt = JSON.parse(
  execFileSync(process.execPath, [join(import.meta.dirname, 'verify.mjs'), ...args.slice(0, 4)], {
    windowsHide: true,
    encoding: 'utf8'
  })
)
const { target, nodeSha256 } = receipt
const root = realpathSync(join(resolve(args[3]), 'out'))
const dir = join(root, 'orcad')
const browser = orcadAgentBrowserNativeName(
  process.platform,
  process.arch,
  target.endsWith('-musl') ? 'musl' : 'glibc'
)
const version = computeOrcadFullVersion(dir, { target, agentBrowserFilename: browser })
assert.equal(readFileSync(join(dir, '.version'), 'utf8').trim(), version)
const web = orcadMobileWebAssetFilenames(readFileSync(join(dir, ORCAD_MOBILE_WEB_MANIFEST), 'utf8'))
const names = [...orcadArtifactFilenames(target, web), '.version', 'daemon-relay-entry.js']
if (existsSync(join(dir, browser))) names.push(browser)
const runtime = 'runtimes/node-' + nodeSha256 + '/' + orcadNodeRuntimeExecutable(target)
const files = [...names.map((name) => 'orcad/' + name), runtime]
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const expected = new Map()
for (const name of files) {
  const path = join(root, name)
  if (!lstatSync(path).isFile() || realpathSync(path) !== path || expected.has(name))
    throw new Error('Invalid file: ' + name)
  expected.set(name, digest(path))
}
await pipeline(
  create({ cwd: root, gzip: true, portable: true, noMtime: true }, files),
  createWriteStream(output, { flags: 'wx', mode: 0o600 })
)
const unpack = mkdtempSync(join(tmpdir(), 'private-orcad-'))
try {
  const seen = new Set()
  await extract({
    file: output,
    cwd: unpack,
    strict: true,
    filter(name, entry) {
      if (entry.type !== 'File' || !expected.has(name) || seen.has(name)) return false
      seen.add(name)
      return true
    }
  })
  assert.equal(seen.size, files.length)
  for (const [name, sha] of expected) assert.equal(digest(join(unpack, name)), sha, name)
  const home = join(unpack, 'home')
  mkdirSync(home)
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    ORCA_USER_DATA: home,
    ORCA_USER_DATA_PATH: home,
    ORCA_BACKGROUND_LAUNCH: '1'
  }
  delete env.NODE_PATH
  delete env.NODE_OPTIONS
  const run = (...argv) =>
    execFileSync(join(unpack, runtime), argv, {
      cwd: unpack,
      env,
      windowsHide: true,
      stdio: 'pipe',
      timeout: 60000
    })
  run('orcad/orcad-server.js', '--orcad-structured-provider-load-check')
  assert.ok(run('orcad/out/cli/index.js', '--help').length > 0)
} finally {
  rmSync(unpack, { recursive: true, force: true, maxRetries: 4 })
}
const sha = digest(output)
writeFileSync(output + '.sha256', sha + '  ' + basename(output) + '\n', { flag: 'wx' })
console.log('Verified', target, version, files.length, 'files / provider / CLI / SHA-256', sha)
