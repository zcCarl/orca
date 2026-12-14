import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { compileInstance } from '../vps/client.mjs'

const [directory, pin, application, stage, output, mode] = process.argv.slice(2)
if (!output || (mode && mode !== '--verify') || process.argv.length > 8)
  throw new Error(
    'node mobile.mjs <public-dir> <fingerprint> <app.id> <stage> <export-directory> [--verify]'
  )
const instance = compileInstance(resolve(directory), pin, application)
const root = realpathSync(stage)
const cwd = join(root, 'mobile')
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
assert.deepEqual(json(join(root, 'src/shared/private-cloud/deployment.json')), instance)
const dest = resolve(output)
const env = {
  ...process.env,
  ORCA_BACKGROUND_LAUNCH: '1',
  CI: '1',
  EXPO_NO_TELEMETRY: '1',
  EXPO_OFFLINE: '1',
  EXPO_NO_DOTENV: '1',
  ORCA_IOS_APS_ENVIRONMENT: 'production',
  NODE_ENV: 'production',
  EXPO_HOME: join(root, '.expo-private')
}
for (const name of Object.keys(env)) {
  if (
    /^(?:EXPO_PUBLIC_|EXPO_TOKEN$|ORCA_(?!IOS_APS_ENVIRONMENT$|BACKGROUND_LAUNCH$)|NODE_OPTIONS$|NODE_PATH$)/i.test(
      name
    )
  )
    delete env[name]
}
const expo = (args, stdio) =>
  execFileSync(process.execPath, [join('node_modules', 'expo', 'bin', 'cli'), ...args], {
    cwd,
    env,
    stdio,
    windowsHide: true,
    encoding: 'utf8'
  })
const config = JSON.parse(
  expo(['config', '--type', 'public', '--json'], ['ignore', 'pipe', 'inherit'])
)
assert.equal(config.ios.bundleIdentifier, application)
assert.equal(config.android.package, application)
assert.equal(config.scheme, 'orca-' + instance.namespace)
assert.equal(config.ios.entitlements['aps-environment'], 'production')
assert.ok(!config.android.googleServicesFile && !config.extra?.eas?.projectId)
if (!mode) mkdirSync(dest, { mode: 0o700 })
const platforms = {}
for (const platform of ['android', 'ios']) {
  const folder = join(dest, platform)
  if (!mode)
    expo(
      ['export', '--platform', platform, '--max-workers', '2', '--output-dir', folder],
      'inherit'
    )
  const metadata = json(join(folder, 'metadata.json'))
  assert.equal(metadata.bundler, 'metro')
  const { bundle, assets } = metadata.fileMetadata[platform]
  assert.match(bundle, new RegExp('^_expo/static/js/' + platform + '/index-[a-f0-9]+[.]hbc$'))
  const bytes = readFileSync(join(folder, bundle))
  assert.equal(bytes.subarray(0, 8).toString('hex'), 'c61fbc03c103191f')
  for (const value of [
    instance.namespace,
    instance.bundle.signature,
    instance.bundle.payload,
    instance.issuer,
    application
  ]) {
    assert.ok(bytes.includes(value), 'Private configuration missing from ' + platform)
  }
  assert.ok(assets.length > 0)
  const hashes = {}
  const hash = (data) => createHash('sha256').update(data).digest('hex')
  for (const asset of assets) {
    const name = asset.path.replaceAll('\\', '/')
    assert.match(name, /^assets\/[a-f0-9]+$/)
    const path = join(folder, name)
    assert.ok(statSync(path).isFile() && realpathSync(path) === path)
    hashes[name] = hash(readFileSync(path))
  }
  platforms[platform] = {
    bundle,
    bytes: bytes.length,
    sha256: hash(bytes),
    assets: assets.length,
    hashes
  }
}
const receipt = {
  schema: 1,
  application,
  namespace: instance.namespace,
  revision: instance.revision,
  platforms
}
const file = join(dest, 'mobile-build.json')
if (mode) assert.deepEqual(json(file), receipt)
else writeFileSync(file, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' })
for (const [name, value] of Object.entries(platforms))
  console.log(name, value.bytes, value.sha256, value.assets)
