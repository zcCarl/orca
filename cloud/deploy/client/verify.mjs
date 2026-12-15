import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { readFileSync, readdirSync } from 'node:fs'
import { compileInstance } from '../vps/client.mjs'
import { orcadNodeRuntimeExecutable } from '../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { currentTarget } from '../../../config/scripts/orcad-distribution/prebuilds/server-build-target.mjs'
import { NODE_RUNTIME_ASSETS } from '../../../src/shared/node-runtime/node-runtime-pin.ts'

const [, , directory, fingerprint, application, destination] = process.argv
if (!destination || process.argv.length !== 6) {
  throw new Error('node verify.mjs <public-dir> <fingerprint> <app.id> <build-directory>')
}
const instance = compileInstance(resolve(directory), fingerprint, application)
const root = resolve(destination)
const out = join(root, 'out')
const require = createRequire(join(root, 'package.json'))
const read = (file) => readFileSync(join(out, file), 'utf8')
const json = (file) => JSON.parse(read(file))
const hash = (file) =>
  createHash('sha256')
    .update(readFileSync(join(out, file)))
    .digest('hex')
const target = currentTarget()
const { namespace, bundle, origins } = instance
const scheme = 'orca-' + namespace

assert.deepEqual(require('./src/shared/private-cloud/deployment.json'), instance)
assert.deepEqual(json('shared/private-cloud/deployment.json'), instance)
const desktop = require('./config/electron-builder.config.cjs')
assert.equal(desktop.appId, application + '.desktop')
assert.deepEqual(
  desktop.protocols.map((entry) => entry.schemes),
  [[scheme]]
)
assert.deepEqual(desktop.publish, {
  provider: 'generic',
  url: origins.distribution + '/releases/stable/'
})
const mobile = require('./mobile/app.config.js')({ config: require('./mobile/app.json').expo })
assert.equal(mobile.ios.bundleIdentifier, application)
assert.equal(mobile.android.package, application)
assert.equal(mobile.scheme, scheme)
assert.deepEqual(mobile.extra, {})
const home = require('./out/shared/private-cloud/instance-home.js')
const expected = join(root, 'orca-private-' + namespace)
assert.equal(home.instanceHome(root), expected)
assert.equal(home.instanceHome(expected), expected)
const compiled = require('./out/shared/private-cloud/instance.js')
assert.equal(compiled.pinnedInstance.bundle.signature, bundle.signature)
assert.equal(compiled.privateInstanceExpired(), false)

function matches(source) {
  return [bundle.signature, bundle.payload, namespace, instance.issuer].every((value) =>
    source.includes(value)
  )
}
function findBundle(dir, prefix = '') {
  const files = readdirSync(join(out, dir)).filter(
    (name) => name.startsWith(prefix) && name.endsWith('.js')
  )
  for (const name of files) {
    const file = dir + '/' + name
    if (matches(read(file))) return file
  }
  throw new Error('No matching private manifest in ' + dir)
}
const main = findBundle('main/chunks')
const renderer = findBundle('renderer/assets')
const worker = readdirSync(join(out, 'main/chunks')).find((name) =>
  /^node-worker-core-.*\.js$/.test(name)
)
assert.ok(worker)
const core = read('main/chunks/' + worker)
assert.ok(core.includes('orca-private-' + namespace))
assert.ok(!core.includes(bundle.payload) && !core.includes('tweetnacl'))
const runtime = NODE_RUNTIME_ASSETS[target].executableSha256
const executable = orcadNodeRuntimeExecutable(target)
assert.equal(hash('runtimes/node-' + runtime + '/' + executable), runtime)
assert.equal(read('orcad/.server-target').trim(), target)
assert.equal(read('orcad/.runtime-node').trim(), runtime)
const template = json('orcad-template/orcad-template.json')
assert.ok(template.targets[target])
const entries = [
  main,
  renderer,
  'main/chunks/' + worker,
  'cli/index.js',
  'renderer/.orca-web-client-files.json',
  'mobile-web/manifest.json',
  'orcad-template/orcad-template.json'
]
for (const dir of ['orcad', 'orcad-template']) {
  for (const file of ['orcad-server.js', 'orcad.js', 'out/cli/index.js']) {
    const name = dir + '/' + file
    assert.ok(matches(read(name)), 'Unexpected deployment in ' + name)
    if (dir === 'orcad-template') assert.equal(hash(name), template.commonSha256[file])
    entries.push(name)
  }
  assert.equal(hash(dir + '/out/mobile-web/manifest.json'), hash('mobile-web/manifest.json'))
}
console.log(
  JSON.stringify(
    {
      schema: 1,
      target,
      namespace,
      revision: instance.revision,
      application,
      scheme,
      version: json('package.json').version,
      sourceBase: json('package.json').commit,
      nodeSha256: runtime,
      mobileWeb: json('mobile-web/manifest.json').buildId,
      sha256: Object.fromEntries(entries.map((file) => [file, hash(file)]))
    },
    null,
    2
  )
)
