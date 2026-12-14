import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { verifyAndroidLibraries } from './verify-android-libraries.mjs'
import { compileInstance } from '../vps/client.mjs'

const [directory, pin, application, file, record, mode] = process.argv.slice(2)
if (!record || (mode && mode !== '--verify') || process.argv.length > 8) {
  throw new Error(
    'node verify-android.mjs <public-dir> <fingerprint> <app.id> <apk> <receipt.json> [--verify]'
  )
}
const instance = compileInstance(resolve(directory), pin, application)
const apk = resolve(file)
const tools = join(process.env.ANDROID_HOME, 'build-tools', '37.0.0')
const exe = process.platform === 'win32' ? '.exe' : ''
const run = (program, ...args) =>
  execFileSync(program + exe, args, {
    cwd: dirname(apk),
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024
  })
const aapt = join(tools, 'aapt')
const signing = run(
  join(process.env.JAVA_HOME, 'bin', 'java'),
  '-jar',
  join(tools, 'lib', 'apksigner.jar'),
  'verify',
  '--verbose',
  '--print-certs',
  apk
)
assert.match(signing, /Verified using v[23] scheme .*: true/)
assert.match(signing, /Number of signers: 1\b/)
assert.match(signing, /^(?:V[23] Signer:|Signer #1) certificate DN: .*CN=Android Debug\b/im)
const certificate = signing.match(
  /^(?:V[23] Signer:|Signer #1) certificate SHA-256 digest: ([a-f0-9]{64})/im
)?.[1]
assert.ok(certificate)
run(join(tools, 'zipalign'), '-c', '-P', '16', '4', apk)
const badging = run(aapt, 'dump', 'badging', basename(apk))
const manifest = run(aapt, 'dump', 'xmltree', basename(apk), 'AndroidManifest.xml')
const resources = run(aapt, 'dump', 'resources', basename(apk))
assert.equal(badging.match(/package: name='([^']+)'/)?.[1], application)
assert.doesNotMatch(badging, /application-debuggable/)
const scheme = `orca-${instance.namespace}`
const schemes = [...manifest.matchAll(/android:scheme[^=\n]*="([^"]+)"/g)].map((m) => m[1])
assert.ok(schemes.includes(scheme))
assert.ok(schemes.every((s) => [scheme, `exp+${scheme}`, 'https', 'http'].includes(s)))
assert.doesNotMatch(
  resources,
  /:string\/(google_app_id|gcm_defaultSenderId|google_api_key|google_storage_bucket)\b/
)
const sdk = badging.match(/sdkVersion:'(\d+)'/)
const target = badging.match(/targetSdkVersion:'(\d+)'/)
const version = badging.match(/versionName='([^']+)'/)
assert.ok(sdk && target && version)
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const bytes = readFileSync(apk)
const asset = 'assets/index.android.bundle'
const libs = verifyAndroidLibraries(bytes)
const files = unzipSync(bytes, { filter: ({ name }) => name === asset })
const bundle = Buffer.from(files[asset])
assert.equal(bundle.subarray(0, 8).toString('hex'), 'c61fbc03c103191f')
for (const value of [
  instance.namespace,
  instance.bundle.payload,
  instance.bundle.signature,
  instance.issuer,
  application
]) {
  assert.ok(bundle.includes(value), 'Missing signed instance data')
}
for (const entries of Object.values(libs)) {
  for (const name of ['libhermesvm.so', 'libreactnative.so', 'libsodium.so', 'liblibsodium.so']) {
    assert.ok(entries.includes(name), name)
  }
  entries.sort()
}
const result = {
  schema: 1,
  scope: 'Local debug certificate, offline APK inspection only',
  application,
  namespace: instance.namespace,
  revision: instance.revision,
  scheme,
  version: version[1],
  minSdk: Number(sdk[1]),
  targetSdk: Number(target[1]),
  sha256: hash(bytes),
  bytes: bytes.length,
  certificate,
  zipalign16k: true,
  hermesSha256: hash(bundle),
  libs
}
if (mode) {
  assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), result)
} else {
  writeFileSync(record, `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' })
}
console.log(application, result.version, result.targetSdk, result.sha256)
