import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { compileInstance } from '../vps/client.mjs'
import { verifyPackagedOrcadTemplate } from '../../../config/scripts/orcad-distribution/template/verify-packaged-orcad-template.cjs'
import {
  ORCAD_TEMPLATE_TARGETS,
  pinnedNodeRuntimeAsset
} from '../../../src/shared/node-runtime/node-runtime-pin.ts'

const [directory, pin, application, stage, destination, mode, selected] = process.argv.slice(2)
if (
  !destination ||
  (process.argv.length !== 7 && !(process.argv.length === 9 && mode === '--rehearse' && selected))
) {
  throw new Error(
    'node verify-template.mjs <public-dir> <fingerprint> <app.id> <stage> <new-cache> [--rehearse target,...]'
  )
}
assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
const instance = compileInstance(resolve(directory), pin, application)
const root = realpathSync(stage)
const resources = join(root, 'out')
const templateDir = join(resources, 'orcad-template')
const targets = selected ? selected.split(',') : ORCAD_TEMPLATE_TARGETS
assert.equal(new Set(targets).size, targets.length)
for (const target of targets) {
  assert.ok(ORCAD_TEMPLATE_TARGETS.includes(target), target)
}
const read = (path) => readFileSync(path, 'utf8')
assert.deepEqual(JSON.parse(read(join(root, 'src/shared/private-cloud/deployment.json'))), instance)
if (selected) {
  verifyPackagedOrcadTemplate(resources, targets)
} else {
  verifyPackagedOrcadTemplate(resources)
}
const manifest = read(join(templateDir, 'orcad-template.json'))
assert.equal(JSON.parse(manifest).schemaVersion, 3, 'Expected an unbundled Node template')
const cacheRoot = resolve(destination)
mkdirSync(cacheRoot)
const outfile = join(cacheRoot, 'materializer.cjs')
await build({
  absWorkingDir: root,
  entryPoints: ['src/main/orcad/artifact-slots/orcad-artifact-materializer.ts'],
  platform: 'node',
  format: 'cjs',
  bundle: true,
  outfile
})
const { materializeOrcadArtifact } = createRequire(import.meta.url)(outfile)
const report = {
  scope: selected ? 'rehearsal only' : 'Node template, not an installer',
  namespace: instance.namespace,
  revision: instance.revision,
  manifestSha256: createHash('sha256').update(manifest).digest('hex'),
  missing: ORCAD_TEMPLATE_TARGETS.filter((target) => !targets.includes(target)),
  slots: {}
}
for (const target of targets) {
  const options = { cacheRoot, templateDir }
  const dir = await materializeOrcadArtifact(target, options)
  assert.equal(await materializeOrcadArtifact(target, options), dir)
  assert.equal(read(join(dir, '.server-target')).trim(), target)
  const node = read(join(dir, '.runtime-node')).trim()
  assert.equal(node, pinnedNodeRuntimeAsset(target).executableSha256)
  for (const file of ['orcad-server.js', 'orcad.js', 'out/cli/index.js']) {
    const source = read(join(dir, file))
    for (const value of [
      instance.bundle.signature,
      instance.bundle.payload,
      instance.issuer,
      instance.namespace
    ]) {
      assert.ok(source.includes(value), `Missing private instance: ${target}/${file}`)
    }
  }
  const version = read(join(dir, '.version')).trim()
  report.slots[target] = { version, node }
  console.log('OK: materialized and reused', target, version)
}
writeFileSync(join(cacheRoot, 'verification.json'), `${JSON.stringify(report, null, 2)}\n`, {
  flag: 'wx'
})
console.log(report.scope, 'missing:', report.missing.join(',') || 'none')
