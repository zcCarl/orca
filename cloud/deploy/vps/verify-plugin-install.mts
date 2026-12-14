import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:https'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { catalogServer } from './catalog.mjs'
import { verifyPluginRuntime } from './verify-plugin-runtime.mts'

export async function verifyPluginInstall(app, dir, revoked) {
  const root = join(dir, 'plugin-journey')
  const pluginsDir = join(root, 'plugins')
  const pluginKey = 'sample.disabled'
  const hostVersion = '1.2.3'
  const catalog = app.OFFICIAL_MARKETPLACE_GIT_SOURCE
  const origin = new URL(catalog.url).origin
  const source = { kind: 'git', url: origin + '/sample/disabled.git', ref: 'main' }
  const ca = join(root, 'test.pem')
  const key = join(root, 'test.key')
  const git = async (...args) =>
    (
      await promisify(execFile)(
        'git',
        [...(process.platform === 'win32' ? ['-c', 'http.sslBackend=openssl'] : []), ...args],
        {
          cwd: root,
          windowsHide: true,
          timeout: 15000,
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_TERMINAL_PROMPT: '0',
            GIT_SSL_CAINFO: ca,
            GIT_ALLOW_PROTOCOL: 'file:https'
          }
        }
      )
    ).stdout.trim()
  await mkdir(root)
  async function commit(repo) {
    await git('-C', repo, 'add', '.')
    await git(
      '-C',
      repo,
      '-c',
      'user.name=Synthetic',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-m',
      'fixture'
    )
    return git('-C', repo, 'rev-parse', 'HEAD')
  }
  async function publish(repo, path) {
    await git('clone', '--bare', '--no-local', repo, path)
    await writeFile(join(root, path, 'git-daemon-export-ok'), '')
  }
  async function version(version) {
    await writeFile(
      join(root, 'work', 'orca-plugin.json'),
      JSON.stringify({
        manifestVersion: 1,
        id: 'disabled',
        publisher: 'sample',
        name: 'Synthetic',
        version,
        engines: { orca: '>=1.0.0' },
        pluginApi: 1,
        main: 'worker.js',
        capabilities: [],
        contributes: {
          panels: [{ id: 'panel', title: 'Panel', entry: 'panel.html' }],
          commands: [],
          events: []
        }
      })
    )
    await writeFile(join(root, 'work', 'panel.html'), `<p>${version}</p>`)
    await writeFile(join(root, 'work', 'worker.js'), 'export default async function () {}')
    return commit('work')
  }
  await git('init', '-b', 'main', 'work')
  const first = await version('1.0.0')
  await publish('work', 'sample/disabled.git')
  await git('init', '-b', 'main', 'index')
  await writeFile(
    join(root, 'index', 'orca-marketplace.json'),
    JSON.stringify({
      name: 'Private plugins',
      owner: 'catalog',
      plugins: [{ id: pluginKey, source }]
    })
  )
  const resolvedCommit = await commit('index')
  await publish('index', 'catalog/official.git')
  await promisify(execFile)(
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
    { windowsHide: true, timeout: 15000 }
  )
  const catalogHttp = catalogServer(root)
  const server = createServer(
    { cert: await readFile(ca), key: await readFile(key) },
    (req, res) => {
      catalogHttp.emit('request', req, res)
    }
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const local = `https://127.0.0.1:${server.address().port}`
    app.routeFixtureGit(origin, local, ca)
    await git(
      'clone',
      '--depth=1',
      '--filter=blob:none',
      '--no-checkout',
      local + '/catalog/official.git',
      'preview'
    )
    assert.equal(await git('-C', 'preview', 'rev-parse', 'HEAD'), resolvedCommit)
    const raw = await git('-C', 'preview', 'show', 'HEAD:orca-marketplace.json')
    const [item] = app.pluginMarketplaceSchema.parse(JSON.parse(raw)).plugins
    assert.equal(item.id, pluginKey)
    const input = {
      pluginsDir,
      hostVersion,
      expectedPluginKey: item.id,
      marketplace: { url: catalog.url, ref: catalog.ref, resolvedCommit },
      registeredCatalogs: [{ source: catalog }],
      plugin: { url: item.source.url, ref: item.source.ref }
    }
    const install = (expectedResolvedCommit, options = {}) =>
      app.installPluginFromMarketplace({ ...input, expectedResolvedCommit, ...options })
    async function checkDisk(commit, version) {
      const entry = (await app.readPluginLockfile(pluginsDir)).plugins[pluginKey]
      assert.equal(entry.resolvedCommit, commit)
      assert.equal(entry.source.plugin.url, source.url)
      assert.equal(entry.source.marketplace.resolvedCommit, resolvedCommit)
      const pluginDir = join(pluginsDir, pluginKey)
      assert.equal(await app.readPluginCurrentPointer(pluginDir), entry.contentHash)
      assert.equal(
        await readFile(join(pluginDir, entry.contentHash, 'panel.html'), 'utf8'),
        `<p>${version}</p>`
      )
      return entry.contentHash
    }
    const created = await install(first, { requireMissing: true })
    assert.equal(created.ok, true, created.error)
    const hash = await checkDisk(first, '1.0.0')
    const next = await version('1.1.0')
    await git('-C', 'sample/disabled.git', 'fetch', '../../work', 'refs/heads/main:refs/heads/main')
    const stale = await install(first, { requireInstalled: true })
    assert.equal(stale.ok, false)
    assert.match(stale.error, /changed after preview/)
    assert.equal(await checkDisk(first, '1.0.0'), hash)
    const updated = await install(next, {
      requireInstalled: true,
      expectedInstalledContentHash: hash
    })
    assert.equal(updated.ok, true, updated.error)
    assert.notEqual(await checkDisk(next, '1.1.0'), hash)
    await verifyPluginRuntime(app, root, hostVersion, pluginKey)
    const rollback = { pluginsDir, pluginKey, hostVersion }
    const blockedPluginReason = (key) => revoked.reason(key)
    const refused = await app.rollbackInstalledPlugin({ ...rollback, blockedPluginReason })
    assert.equal(refused.ok, false)
    assert.match(refused.error, /revoked/)
    await checkDisk(next, '1.1.0')
    const reverted = await app.rollbackInstalledPlugin(rollback)
    assert.equal(reverted.ok, true, reverted.error)
    assert.equal(await checkDisk(first, '1.0.0'), hash)
    const denied = await install(next, { requireInstalled: true, blockedPluginReason })
    assert.equal(denied.ok, false)
    assert.match(denied.error, /revoked/)
    assert.equal(await checkDisk(first, '1.0.0'), hash)
    console.log(
      'OK: desktop marketplace install, moved ref denied, upgrade, rollback, persisted signed revocation blocks update and rollback'
    )
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
