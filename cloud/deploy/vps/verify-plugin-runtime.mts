import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

export async function verifyPluginRuntime(app, userDataPath, hostVersion, pluginKey) {
  const hostEntryPath = join(userDataPath, 'plugin-host-entry.cjs')
  await build({
    entryPoints: [
      fileURLToPath(
        new URL('../../../src/main/plugins/workers/plugin-host-entry.ts', import.meta.url)
      )
    ],
    outfile: hostEntryPath,
    bundle: true,
    platform: 'node',
    format: 'cjs'
  })
  const consents = {}
  const kills = new app.PluginKillListService({ pluginsDataDir: join(userDataPath, 'safety') })
  await kills.initialize()
  assert.equal(kills.find(pluginKey), null)
  let starts = 0
  let running = false
  let runningAtRevocation = false
  const exited = Promise.withResolvers()
  const service = new app.PluginService({
    userDataPath,
    hostVersion,
    hostEntryPath,
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => [],
    getPluginConsents: () => consents,
    getDevPluginPaths: () => [],
    getPluginKillListEntry: (key) => kills.find(key),
    workerFactory: async (options) => {
      const handle = await app.startPluginWorker(options)
      starts++
      running = true
      handle.onExit((code) => {
        running = false
        exited.resolve(code)
      })
      return handle
    }
  })
  let reconciliation
  const unsubscribe = kills.onChanged(() => {
    runningAtRevocation = running
    reconciliation = service.reconcileActivationState()
  })
  try {
    await service.initialize()
    const discovered = service.findValidPlugin(pluginKey)
    assert(discovered, 'installed plugin missing from desktop discovery')
    consents[pluginKey] = discovered.consentFingerprint
    await service.reconcileActivationState()
    const approved = service.findApprovedPlugin(pluginKey)
    assert(approved, 'synthetic plugin consent not reconciled')
    await service.eventDelivery.ensureWorker(approved)
    assert.equal(starts, 1)
    await kills.refresh()
    assert.equal(kills.reason(pluginKey), 'revoked')
    assert.equal(service.findApprovedPlugin(pluginKey, true), null)
    assert.equal(service.getGrantedCapabilities(pluginKey), null)
    assert(reconciliation)
    await reconciliation
    assert.equal(runningAtRevocation, true, 'worker exited before receiving signed revocation')
    const deadline = AbortSignal.timeout(10000)
    await Promise.race([
      exited.promise,
      new Promise((_, reject) =>
        deadline.addEventListener('abort', () => reject(deadline.reason), { once: true })
      )
    ])
    assert.equal(running, false)
    await assert.rejects(async () => service.eventDelivery.ensureWorker(approved))
    assert.equal(starts, 1)
    console.log(
      'OK: installed desktop plugin discovered / Node worker started / signed revocation removed approval and stopped worker / stale restart denied'
    )
  } finally {
    unsubscribe()
    kills.dispose()
    await service.dispose()
  }
}
