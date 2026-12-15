import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { compileInstance } from './client.mjs'
import { verifySkillInstall, botInstaller } from './verify-share-install.mts'

export async function shareClients(root, base) {
  const pub = join(root, 'public'),
    outfile = join(root, 'clients.cjs')
  const pin = createHash('sha256')
    .update(readFileSync(join(pub, 'config.pub'), 'utf8').trim())
    .digest('hex')
  const instance = compileInstance(pub, pin, 'test.orca.synthetic')
  const checkout = fileURLToPath(new URL('../../../', import.meta.url))
  await build({
    platform: 'node',
    format: 'cjs',
    bundle: true,
    entryPoints: [
      join(
        checkout,
        'src/main/persistence/profile-state/writer/profile-state-writer-worker-entry.ts'
      )
    ],
    outfile: join(root, 'profile-state-writer-worker-entry.cjs'),
    plugins: [
      {
        name: 'private-writer',
        setup(b) {
          b.onLoad({ filter: /private-cloud[\\/]deployment\.json$/ }, () => ({
            loader: 'json',
            contents: JSON.stringify(instance)
          }))
        }
      }
    ]
  })
  await build({
    platform: 'node',
    format: 'cjs',
    bundle: true,
    outfile,
    stdin: {
      resolveDir: checkout,
      contents: `
 export * from './src/main/skills/cloud/skill-cloud-package-service'
 export * from './src/main/bots/sharing/bot-share-client'
 export * from './src/main/bots/sharing/bot-share-receive'
 export { BotShareService } from './src/main/bots/sharing/bot-share-service'
 export { createBotFromShare } from './src/main/bots/sharing/bot-share-create'
 export { localBotHomeFilesystem, botsRootFolder } from './src/main/bots/bot-home'
 export { BotController } from './src/main/bots/bot-controller'
 export { BotPersistence } from './src/main/persistence/loading-store/bot-state/bot-persistence'
 export { ProjectCollectionOperations } from './src/main/persistence/loading-store/project-catalog/project-collection-operations'
 export { WriteSchedulingOperations } from './src/main/persistence/loading-store/profile-writing/write-scheduling'
 export { getOrcaProfileDataFile, getOrcaProfileStateDatabaseFile } from './src/shared/orca-profiles/profile-state-storage-paths'
 export { getDefaultPersistedState } from './src/shared/orca-profiles/constants'
 export { migrateProfileStateToSqlite } from './src/main/persistence/profile-state/startup/profile-state-migration'
 export { ProfileStateSqliteAuthority } from './src/main/persistence/profile-state/profile-state-sqlite-authority'
 export { ProfileStateWorkerAuthority } from './src/main/persistence/profile-state/profile-state-worker-authority'
 export { botShareCreateDeps } from './src/main/runtime/rpc/methods/bots-share-create-deps'
 export { createAutomation, deleteAutomation, listAutomations } from './src/main/persistence/scheduling-automations/automation-definition-operations'
 export { RepoLifecycleOperations } from './src/main/persistence/loading-store/project-catalog/repo-lifecycle-operations'
 export { MetadataLineageOperations } from './src/main/persistence/loading-store/workspace-lineage/metadata-lineage-operations'
 export { OrcadTerminalRestoreHintStore } from './src/main/persistence/migrating-orcad-catalog/terminal-history/orcad-terminal-restore-hint-store'
 export { useBotToolCredentialsRoot } from './src/main/bots/bot-tool-credentials'
 export { botToolsPath } from './src/main/bots/bot-tools-path'
 export { BOT_SHARED_SETUP_FILE } from './src/shared/bots/bot-shared-from'
 export * from './src/main/skills/package-download/skill-package-origins'
 export { executeSkillInstallRequest } from './src/main/skills/install/skill-install-request'
 export { executeSkillBundleInstallRequest } from './src/main/skills/install/skill-bundle-install-request'
 export { readSkillInstallReceipt } from './src/main/skills/transaction-state/skill-install-provenance'
 `
    },
    plugins: [
      {
        name: 'isolated-profiles',
        setup(b) {
          b.onResolve({ filter: /^[a-z@]/ }, ({ path, resolveDir }) => {
            if (path.startsWith('node:')) return
            return {
              path: createRequire(join(resolveDir, 'index.cjs')).resolve(path),
              external: true
            }
          })
          b.onLoad({ filter: /[\\/]plugin-skill-sources\.ts$/ }, () => ({
            contents: `export async function discoverPluginSkillSources(){return []}`
          }))
          b.onLoad({ filter: /private-cloud[\\/]deployment\.json$/ }, () => ({
            loader: 'json',
            contents: JSON.stringify(instance)
          }))
          b.onLoad({ filter: /[\\/]skill-cloud-auth\.ts$/ }, () => ({
            contents: `export const runSkillCloudOperation=({options,operation})=>options.syntheticAuth(operation)`
          }))
          b.onLoad({ filter: /[\\/]skill-operation-observability\.ts$/ }, () => ({
            contents: `export function startSkillPhaseOperation(){return {complete(){},fail(){}}}
              export const startSkillInstallOperation=startSkillPhaseOperation
              export const startSkillBundleInstallOperation=startSkillPhaseOperation`
          }))
        }
      }
    ]
  })
  const app = createRequire(import.meta.url)(outfile)
  app.useBotToolCredentialsRoot(join(root, 'recipient-data', 'synthetic-tool-store'))
  const installBot = botInstaller(app, root)
  return async function accept(kind, shareId, versionId, token, expectedAuth, install) {
    const original = globalThis.fetch
    let authorizations = 0
    const auth = async (op) => {
      authorizations++
      return { status: 'ok', value: await op(token, instance.origins.share) }
    }
    try {
      globalThis.fetch = async (input, init) => {
        const url = new URL(input)
        if (url.origin === instance.origins.content) {
          assert(!new Headers(init.headers).has('authorization'))
          assert.equal(init.redirect, 'manual')
        } else {
          assert.equal(url.origin, instance.origins.share)
          assert.equal(init.redirect, 'error')
          assert.equal(init.credentials, 'omit')
          if (new Headers(init.headers).has('authorization'))
            assert(new Headers(init.headers).get('authorization') === 'Bearer ' + token)
        }
        return original(base + url.pathname + url.search, init)
      }
      if (kind === 'bot') {
        const client = new app.BotShareClient({ auth })
        const download = {
          temporaryRoot: root,
          allowedOrigins: app.skillPackageDownloadOrigins(false),
          requireHttps: true
        }
        const service = new app.BotShareService({ client, download })
        const review = await service.review(shareId)
        assert.equal(review.versionId, versionId)
        if (install) await installBot(service, review, install)
      } else {
        const client = new app.SkillCloudService(root),
          options = { syntheticAuth: auth }
        const resolved = await client.resolveShare(shareId, options)
        assert.equal(resolved.value.version.versionId, versionId)
        const grant = await client.createDownloadGrant(shareId, { ...options, versionId })
        assert.equal(grant.value.version.versionId, versionId)
        assert.equal(new URL(grant.value.grant.url).origin, instance.origins.content)
        if (install) await verifySkillInstall(app, root, grant.value, install)
      }
      assert.equal(authorizations, expectedAuth ? (kind === 'bot' && install ? 3 : 2) : 0)
    } finally {
      globalThis.fetch = original
    }
  }
}
