import { prepareResources } from './resources.mjs'
import { verifyPluginInstall } from './verify-plugin-install.mts'
import {
  differentialAssets,
  verifyDifferential,
  verifyImageReview
} from './verify-differential.mts'
import { startDistribution } from '../../apps/private-api/dist/service.js'
import assert from 'node:assert/strict'
import { createHash, sign } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compileInstance } from './client.mjs'
import { reviewRelease, stageReviewed } from './release.mjs'
import { activateRelease } from './activate-release.mjs'
import { loadDistribution } from '../../apps/private-api/dist/distribution.js'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

export async function verifyDistribution({ service, root, base, dir }) {
  const pub = join(root, 'public'),
    appId = 'test.orca.synthetic'
  const pin = createHash('sha256')
    .update(readFileSync(join(pub, 'config.pub'), 'utf8').trim())
    .digest('hex')
  const instance = compileInstance(pub, pin, appId)
  const entries = [],
    key = join(root, 'offline/release.key'),
    data = 'synthetic installer, not executable',
    publishedAt = Date.now()
  for (const [channel, version] of Object.entries({
    stable: '1.2.3',
    rc: '1.2.4-rc.1',
    hourly: '1.2.4-hourly.202612120100',
    adhoc: '1.2.4-adhoc.20261212010020',
    android: '1.2.3',
    ios: '1.2.3',
    resources: '1.0.0'
  })) {
    const tag =
      (['ios', 'android', 'resources'].includes(channel) ? channel + '-' : '') + 'v' + version
    const folder = join(dir, tag)
    if (channel !== 'resources') mkdirSync(folder)
    const files = []
    const add = (name, body) => {
      files.push(name)
      writeFileSync(join(folder, name), body)
    }
    if (channel === 'android') add('private.apk', data)
    else if (channel === 'resources') {
      files.push(...(await prepareResources(instance, folder)))
      const path = join(folder, 'agent-state-rules-engine-1-stable.json')
      const rules = JSON.parse(readFileSync(path, 'utf8'))
      writeFileSync(path, JSON.stringify({ ...rules, version: rules.version + 1 }))
      writeFileSync(
        join(folder, 'kill-list.json'),
        JSON.stringify({
          version: 1,
          generatedAt: new Date().toISOString(),
          plugins: [{ pluginKey: 'sample.disabled', reason: 'revoked' }]
        })
      )
    } else if (channel !== 'ios') {
      add('private.exe', data)
      add('orca-runtime-linux-x64', data)
      add('orca-server-linux-x64.tar.gz', data)
      const sha512 = createHash('sha512').update(data).digest('base64')
      add(
        'latest.yml',
        JSON.stringify({ version, files: [{ url: 'private.exe', sha512, size: data.length }] })
      )
    }
    entries.push({
      channel,
      version,
      files,
      publishedAt,
      ...(channel === 'ios' ? { store: 'https://apps.apple.com/app/id123456789' } : {})
    })
  }
  await differentialAssets(dir, entries, data)
  const plan = { revision: 1, expiresAt: Date.now() + 86400000, entries }
  const stage = join(dir, 'signed'),
    dest = join(root, 'releases')
  await verifyImageReview(dir, () => reviewRelease(dir, plan, pub, pin, appId))
  const review = await reviewRelease(dir, plan, pub, pin, appId)
  await assert.rejects(stageReviewed(dir, review, 'no', key, stage))
  await stageReviewed(dir, review, review.review, key, stage)
  await activateRelease(instance, stage, dest)
  await assert.rejects(activateRelease(instance, stage, dest), /rollback/)
  service.distribution = await loadDistribution(service, dest, instance.releaseKey)
  const url = base + '/releases/v1.2.3/private.exe'
  const part = await fetch(url, { headers: { range: 'bytes=1-5' } })
  assert.equal(part.status, 206)
  assert.equal(await part.text(), data.slice(1, 6))
  assert.equal(
    (await fetch(url, { method: 'HEAD' })).headers.get('content-length'),
    String(data.length)
  )
  assert.equal((await fetch(url, { headers: { range: 'bytes=1000-' } })).status, 416)
  assert.equal((await fetch(base + '/download/ios', { redirect: 'manual' })).status, 302)
  assert.equal(await (await fetch(base + '/download/android')).text(), data)
  assert.match(await (await fetch(base + '/docs')).text(), /Orca Private/)
  assert.match(await (await fetch(base + '/docs/model/worktrees')).text(), /Worktrees/)
  assert.equal(
    (await (await fetch(base + '/plugins/orca-plugin.v2.schema.json')).json()).$id,
    instance.origins.distribution + '/plugins/orca-plugin.v2.schema.json'
  )
  const outfile = join(dir, 'private-updates.cjs')
  await build({
    entryPoints: [
      fileURLToPath(
        new URL(
          '../../../src/main/worker-thread-child-process/worker-thread-child-process-entry.ts',
          import.meta.url
        )
      )
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: join(dir, 'worker-thread-child-process-entry.js')
  })
  await build({
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    stdin: {
      resolveDir: fileURLToPath(new URL('../../../', import.meta.url)),
      contents: `
 export * from './mobile/src/app-update/github-release-update-source'
 export * from './mobile/src/app-update/app-store-update-source'
 export * from './src/main/runtime/bun-aot-runtime-download'
 export * from './src/main/updater/releases/private-feed'
 export { AgentStateRulesLiveUpdater } from './src/main/runtime/agent-state-rules/agent-state-rules-live-update'
 export { resolveOrcadReleaseTarget } from './src/main/orcad/updates/orcad-release-source'
 export { fetchPrivateOrcad } from './src/main/orcad/updates/private-orcad-release'
 export * from './src/main/startup/private-release-floor'
 export * from './src/main/updater/releases/private-update-provider'
 export * from './src/main/updater/updater-generic-feed-options'
 export {createClient} from 'electron-updater/out/providerFactory'
 export * from './src/main/network/http-client'
 export * from './src/main/plugins/catalog/plugin-kill-list-service'
 export { PluginService } from './src/main/plugins/plugin-service'
 export { startPluginWorker } from './src/main/plugins/workers/parent-process/plugin-host-process'
 export * from './src/main/plugins/catalog/plugin-install-stats-service'
 export { installPluginFromMarketplace, rollbackInstalledPlugin, readPluginLockfile } from './src/main/plugins/installation/plugin-install'
 export { readPluginCurrentPointer } from './src/main/plugins/installation/plugin-current-pointer'
 export { routeFixtureGit } from './cloud/deploy/vps/verify-plugin-transport.mts'
 export * from './src/shared/plugins/catalog/plugin-install-link'
 export * from './src/shared/plugins/catalog/plugin-marketplace'
 export * from './src/shared/plugins/installation/plugin-install-lockfile'
 export * from './src/shared/private-cloud/releases'
 export * from './src/shared/updater/release-channel'
 `
    },
    plugins: [
      {
        name: 'isolated',
        setup(b) {
          b.onResolve({ filter: /^\.\/plugin-git-environment$/ }, () => ({
            path: fileURLToPath(new URL('./verify-plugin-transport.mts', import.meta.url))
          }))
          b.onLoad({ filter: /private-cloud[\\/]deployment\.json$/ }, () => ({
            loader: 'json',
            contents: JSON.stringify(instance)
          }))
        }
      }
    ]
  })
  const app = createRequire(import.meta.url)(outfile)
  const origin = instance.origins.distribution
  const original = globalThis.fetch
  const sender = async (url, opts) => {
    assert.equal(new URL(url).origin, origin)
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.redirect, 'error')
    const response = await original(base + new URL(url).pathname, opts)
    return new Response(response.body, { status: response.status, headers: response.headers })
  }
  app.setMainHttpClient({ fetch: sender, proxySession: () => null })
  const requestDeadline = () => AbortSignal.timeout(12000)
  const floor = join(dir, 'release-client', 'revision.json')
  app.persistReleaseFloor(floor)
  const provider = app.createClient(
    app.getGenericUpdateFeedOptions(origin + '/releases/stable'),
    {},
    { platform: 'win32' }
  )
  const update = await provider.getLatestVersion()
  assert.equal(update.version, '1.2.3')
  assert.throws(() => provider.resolveFiles({ ...update }), /unverified_update_plan/)
  const [installer] = provider.resolveFiles(update)
  assert.equal(installer.info.sha512, createHash('sha512').update(data).digest('base64'))
  assert.equal(installer.url.href, origin + '/releases/v1.2.3/private.exe')
  assert.equal(app.allowedInstallerRequest(installer.url.href), true)
  assert.equal(app.allowedInstallerRequest('https://github.com/stablyai/orca'), false)
  assert.equal(app.allowedInstallerRequest(origin + '/releases/v1.2.3/unknown.exe'), false)
  await verifyDifferential({ app, origin, sender, base, dir, data })
  assert.throws(() => app.getGenericUpdateFeedOptions('https://orca.dev/releases/stable'))
  assert.equal(
    (
      await app
        .createGithubReleaseUpdateSource(sender, 'android-v')
        .check('1.1.1', requestDeadline())
    ).url,
    origin + '/releases/android-v1.2.3'
  )
  assert.equal(
    (await app.createAppStoreUpdateSource(sender).check('1.1.1', requestDeadline())).url,
    entries[5].store
  )
  assert.deepEqual(JSON.parse(await app.resourceText('nudge.json', 100, requestDeadline())), {})
  const applied = []
  const updater = new app.AgentStateRulesLiveUpdater({
    userDataPath: dir,
    appVersion: '1.2.3',
    isPackaged: true,
    readSettings: () => ({ agentStateRulesLiveUpdates: true }),
    onActivated: (entry) => applied.push(entry),
    fetch: () => {
      throw new Error('Upstream rule request')
    }
  })
  try {
    await updater.start()
    assert.equal(applied.at(-1)?.source, 'downloaded')
  } finally {
    updater.stop()
  }
  const target = await app.resolveOrcadReleaseTarget({
    arch: 'x64',
    targetTag: 'v1.2.3',
    fetcher: sender,
    signal: requestDeadline()
  })
  assert.equal(target.available, true)
  assert.equal(target.release.tarballUrl, origin + '/releases/v1.2.3/orca-server-linux-x64.tar.gz')
  const archive = await app.fetchPrivateOrcad(target.release, requestDeadline(), sender)
  assert.equal(await archive.response.text(), data)
  await assert.rejects(
    app.fetchPrivateOrcad(
      { ...target.release, expectedSha256: '0'.repeat(64) },
      requestDeadline(),
      sender
    ),
    /private_server_release_changed/
  )
  assert.equal(
    (
      await app.resolveOrcadReleaseTarget({
        arch: 'arm64',
        targetTag: 'v1.2.3',
        fetcher: sender,
        signal: requestDeadline()
      })
    ).reason,
    'asset-missing'
  )
  console.log(
    'OK: signed agent rules activated / Linux server metadata and download / changed digest and missing architecture refused'
  )
  assert.equal(app.OFFICIAL_MARKETPLACE_GIT_SOURCE.url, origin + '/catalog/official.git')
  assert.equal(app.isAllowedPluginGitUrl(origin + '/owner/tool.git'), true)
  assert.equal(app.isAllowedPluginGitUrl('https://github.com/stablyai/orca-plugins.git'), false)
  assert.equal(app.parsePluginInstallLink('orca://plugins/sample.tool'), null)
  assert.equal(
    app.parsePluginInstallLink(
      'orca-' + instance.namespace + '://plugins/sample.tool?catalog=community'
    ).catalog.source.url,
    origin + '/catalog/community.git'
  )
  const pluginsDataDir = join(dir, 'plugins')
  const kills = new app.PluginKillListService({ pluginsDataDir })
  await kills.refresh()
  assert.equal(kills.reason('sample.disabled'), 'revoked')
  const reboot = new app.PluginKillListService({ pluginsDataDir })
  await reboot.initialize()
  assert.equal(reboot.reason('sample.disabled'), 'revoked')
  await verifyPluginInstall(app, dir, reboot)
  assert.deepEqual((await app.fetchPluginInstallStats()).installs, {})
  assert.equal((await app.privateReleases(sender, requestDeadline())).length, 8)
  for (const item of entries.slice(0, 4))
    assert.equal(app.getVersionChannel(item.version), item.channel)
  const tampered = JSON.parse(service.distribution.raw)
  tampered.signature = instance.bundle.signature
  await assert.rejects(app.privateReleases(async () => Response.json(tampered), requestDeadline()))
  const runtime = app.bunAotRuntimeDownloadUrl('1.2.3', 'linux', 'x64')
  assert.equal(runtime, origin + '/releases/v1.2.3/orca-runtime-linux-x64')
  const options = {
    url: runtime,
    installPath: join(dir, 'runtime.bin'),
    signal: requestDeadline(),
    onProgress() {},
    onVerifying() {}
  }

  try {
    globalThis.fetch = async (url, opts) => {
      assert.equal(url, runtime)
      assert.equal(opts.redirect, 'error')
      return original(base + new URL(url).pathname, opts)
    }
    await app.downloadAndVerifyBunAotBinary(options)
    globalThis.fetch = async () => new Response('wrong')
    await assert.rejects(app.downloadAndVerifyBunAotBinary(options), /Checksum mismatch/)
    assert.equal(readFileSync(options.installPath, 'utf8'), data)
  } finally {
    globalThis.fetch = original
  }
  const next = Buffer.from(JSON.stringify({ ...review.document, revision: 2 }))
  const envelope = {
    payload: next.toString('base64url'),
    signature: sign(null, next, readFileSync(key)).toString('base64url')
  }
  await app.privateReleases(async () => Response.json(envelope), requestDeadline())
  const fresh = join(dir, 'fresh.cjs')
  writeFileSync(fresh, readFileSync(outfile))
  const restarted = createRequire(import.meta.url)(fresh)
  restarted.persistReleaseFloor(floor)
  await assert.rejects(restarted.privateReleases(sender, requestDeadline()), /release_rollback/)
  const sha = review.document.releases[0].files[0].sha256
  writeFileSync(join(dest, 'objects', sha), 'corrupt')
  await assert.rejects(loadDistribution(service, dest, instance.releaseKey), /size_mismatch/)
  await startDistribution(service, dest)
  assert.equal(service.distributionState, 'invalid')
  assert.equal((await fetch(base + '/v1/releases/index.json')).status, 503)
  assert.equal((await fetch(base + '/.well-known/jwks.json')).status, 200)
  console.log(
    'OK: reviewed staging / four release channels / atomic activation / signed mobile clients / electron-updater provider / restart floor / range and HEAD / signed plugin revocation persistence / docs and schemas / runtime verified before replacement / corrupt and rollback refused'
  )
}
