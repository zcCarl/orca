import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:https'
import { catalogServer } from './catalog.mjs'
import { prepareCatalogs } from './stage-catalogs.mjs'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { initialize } from './init.mjs'
import { compileInstance } from './client.mjs'
import { preparePrivatePluginResources } from '../../../config/scripts/desktop-distribution/runtime-verification/private-plugin-resources.cjs'
import { hashPackagedPluginTree } from '../../../config/scripts/desktop-distribution/runtime-verification/verify-packaged-plugin-resources.cjs'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'orca-private-plugins-'))
const source = join(repo, 'resources', 'plugins', 'launch')
const original = hashPackagedPluginTree(source)
const root = join(dir, 'plugins', 'launch')
const json = (name) => JSON.parse(readFileSync(join(root, name), 'utf8'))
try {
  const home = join(dir, 'instance')
  initialize(home, 'example.test', 'content.invalid', process.env.OPENSSL_BIN)
  const pub = join(home, 'public')
  const pin = createHash('sha256')
    .update(readFileSync(join(pub, 'config.pub'), 'utf8').trim())
    .digest('hex')
  const config = compileInstance(pub, pin, 'net.example.private')
  const origin = config.origins.distribution
  const outfile = join(dir, 'client.cjs')
  await build({
    entryPoints: [
      join(repo, 'src/main/worker-thread-child-process/worker-thread-child-process-entry.ts')
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: join(dir, 'worker-thread-child-process-entry.js')
  })
  await build({
    platform: 'node',
    format: 'cjs',
    bundle: true,
    outfile,
    stdin: {
      resolveDir: repo,
      contents: `
      export { bootstrapBundledPlugins } from './src/main/plugins/bootstrap/plugin-bundled-bootstrap'
      export { pluginMarketplaceSchema, isOfficialOrganizationGitSource, OFFICIAL_MARKETPLACE_GIT_SOURCE } from './src/shared/plugins/catalog/plugin-marketplace'
      export { validateMarketplaceProvenance } from './src/main/plugins/catalog/plugin-marketplace-provenance'
      export { installPluginFromMarketplace, readPluginLockfile } from './src/main/plugins/installation/plugin-install'
      export { routeFixtureGit } from './cloud/deploy/vps/verify-plugin-transport.mts'
    `
    },
    plugins: [
      {
        name: 'private-client',
        setup(builder) {
          builder.onResolve({ filter: /plugin-git-environment$/ }, ({ importer }) => {
            if (importer.endsWith('verify-plugin-transport.mts')) return
            return { path: join(repo, 'cloud/deploy/vps/verify-plugin-transport.mts') }
          })
          builder.onLoad({ filter: /private-cloud[\\/]deployment\.json$/ }, () => ({
            contents: JSON.stringify(config),
            loader: 'json'
          }))
        }
      }
    ]
  })
  const api = createRequire(import.meta.url)(outfile)
  cpSync(source, root, { recursive: true })
  assert.throws(
    () => preparePrivatePluginResources(join(repo, 'resources'), origin),
    /isolated packaged/
  )
  assert.throws(
    () => preparePrivatePluginResources(dir, 'https://dist.orca.dev'),
    /Invalid private/
  )
  assert.equal(api.pluginMarketplaceSchema.safeParse(json('orca-marketplace.json')).success, false)
  preparePrivatePluginResources(dir, origin)
  const catalog = api.pluginMarketplaceSchema.parse(json('orca-marketplace.json'))
  assert.equal(catalog.owner, 'catalog')
  assert.equal(catalog.plugins.length, 1)
  const item = catalog.plugins[0]
  assert.equal(item.id, 'instance.multipass-recipes')
  assert.equal(item.source.url, `${origin}/instance/multipass-recipes.git`)
  assert.equal(item.source.ref, 'v1.0.0')
  assert.equal(api.isOfficialOrganizationGitSource(item.source.url), false)
  assert.equal(json(`${item.id}/orca-plugin.json`).repository, item.source.url)
  const sourceEntry = api.OFFICIAL_MARKETPLACE_GIT_SOURCE
  api.validateMarketplaceProvenance({ source: sourceEntry }, { marketplace: catalog })
  assert.throws(
    () =>
      api.validateMarketplaceProvenance(
        { source: sourceEntry },
        {
          marketplace: { ...catalog, plugins: [{ ...item, id: 'stablyai.orca-multipass-recipes' }] }
        }
      ),
    /reserved plugin identity/
  )
  const args = [root, pub, pin, 'net.example.private']
  const stage = join(dir, 'exports')
  const { sha256 } = prepareCatalogs(...args)
  const recipe = join(root, item.id, 'recipes/ubuntu-lts.json')
  const bytes = readFileSync(recipe)
  writeFileSync(recipe, Buffer.concat([bytes, Buffer.from('\n')]))
  assert.throws(() => prepareCatalogs(...args, sha256, stage), /reviewed catalog digest/)
  writeFileSync(recipe, bytes)
  const { commits } = prepareCatalogs(...args, sha256, stage)
  assert.throws(() => prepareCatalogs(...args, sha256, stage), /EEXIST/)
  assert.deepEqual(prepareCatalogs(...args, sha256, join(dir, 'repeat')).commits, commits)
  assert.equal(Object.keys(commits).length, 3)
  await verifyDownload(api, origin, sourceEntry, item, commits)
  const options = { root, userDataPath: join(dir, 'user'), hostVersion: '99.0.0' }
  const keys = ['stablyai.orca-github-vscode-theme', 'stablyai.orca-vscode-default-themes']
  for (const key of keys) assert.equal(json(`${key}/orca-plugin.json`).repository, undefined)
  const first = await api.bootstrapBundledPlugins(options)
  assert.deepEqual(first.errors, [])
  assert.deepEqual(first.installed, keys)
  const second = await api.bootstrapBundledPlugins(options)
  assert.deepEqual(second.errors, [])
  assert.deepEqual(second.unchanged, keys)
  assert.equal(hashPackagedPluginTree(source), original)
  const damaged = join(dir, 'damaged')
  cpSync(source, join(damaged, 'plugins', 'launch'), { recursive: true })
  writeFileSync(join(damaged, 'plugins', 'launch', keys[0], 'orca-plugin.json'), '{}')
  assert.throws(() => preparePrivatePluginResources(damaged, origin), /differ from reviewed/)
  console.log(
    'OK: private launch catalog / original bytes preserved / two offline installs and warm restart / corrupt input refused'
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}

async function verifyDownload(api, origin, sourceEntry, item, commits) {
  const expectedResolvedCommit = commits['instance/multipass-recipes.git']
  const resolvedCommit = commits['catalog/official.git']
  const ca = join(dir, 'test.pem')
  const key = join(dir, 'test.key')
  execFileSync(
    process.env.OPENSSL_BIN || 'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      ca
    ],
    { windowsHide: true, stdio: 'ignore', timeout: 15000 }
  )
  const http = catalogServer(join(dir, 'exports'))
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  try {
    for (const name of Object.keys(commits)) {
      const response = await fetch(
        `http://127.0.0.1:${http.address().port}/${name}/info/refs?service=git-upload-pack`
      )
      assert.equal(response.status, 404)
      writeFileSync(join(dir, 'exports', name, 'git-daemon-export-ok'), '', { flag: 'wx' })
    }
  } finally {
    http.close()
    http.closeAllConnections()
  }
  console.log(
    'OK: three reproducible bare repositories, stale approval and overwrite refused, exports disabled by default'
  )
  let received = 0
  const server = createServer({ cert: readFileSync(ca), key: readFileSync(key) }, (req, res) => {
    if (req.url === '/instance/multipass-recipes.git/git-upload-pack') received++
    http.emit('request', req, res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    api.routeFixtureGit(origin, `https://127.0.0.1:${server.address().port}`, ca)
    const pluginsDir = join(dir, 'installed')
    const result = await api.installPluginFromMarketplace({
      pluginsDir,
      hostVersion: '99.0.0',
      expectedPluginKey: item.id,
      marketplace: { url: sourceEntry.url, ref: sourceEntry.ref, resolvedCommit },
      registeredCatalogs: [{ source: sourceEntry }],
      plugin: { url: item.source.url, ref: item.source.ref },
      expectedResolvedCommit,
      requireMissing: true
    })
    assert.equal(result.ok, true, result.error)
    assert(received > 0)
    const record = (await api.readPluginLockfile(pluginsDir)).plugins[item.id]
    assert.equal(record.resolvedCommit, expectedResolvedCommit)
    assert.equal(record.source.plugin.url, item.source.url)
    const recipe = 'recipes/ubuntu-lts.json'
    assert.deepEqual(
      readFileSync(join(pluginsDir, item.id, record.contentHash, recipe)),
      readFileSync(join(root, item.id, recipe))
    )
    console.log(
      'OK: private marketplace provenance, reserved identity refused, TLS Git install and exact recipe bytes'
    )
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
