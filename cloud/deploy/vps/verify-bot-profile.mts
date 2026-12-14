import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'

export async function openBotProfile(app, root, initialize = false) {
  const profileId = 'synthetic-bot-recipient'
  const userData = join(root, 'recipient-data')
  const botsRoot = app.botsRootFolder({ userData, home: root, appData: join(root, 'appdata') })
  assert.equal(botsRoot, join(userData, 'bots'))
  const databaseFile = app.getOrcaProfileStateDatabaseFile(profileId, userData)
  assert.equal(existsSync(databaseFile), !initialize)
  const authority = initialize
    ? app.migrateProfileStateToSqlite({
        databaseFile,
        profileId,
        dataFile: app.getOrcaProfileDataFile(profileId, userData),
        serializedState: JSON.stringify(app.getDefaultPersistedState(userData))
      }).authority
    : new app.ProfileStateSqliteAuthority(databaseFile, profileId)
  let writer
  try {
    const state = JSON.parse(authority.readSerializedState())
    const revision = authority.revision
    writer = new app.ProfileStateWorkerAuthority(authority.retireForWorker(), {
      workerPath: join(root, 'profile-state-writer-worker-entry.cjs')
    })
    await writer.ready
    const commit = async () => {
      await writer.writeSerializedState(Buffer.from(JSON.stringify(state)))
      await writer.assertCurrentRevision()
    }
    // Only explicit flushes run here; no UI debounce or automation runner.
    const runtime = {
      state,
      orcadTerminalRestoreHints: new app.OrcadTerminalRestoreHintStore(join(userData, 'restore')),
      writesFrozen: true,
      dirtyProfileStateDomains: new Set(),
      stateWriteListeners: new Set(),
      workspaceSessionWriteListeners: new Set(),
      workspaceSessionOperationListeners: new Set(),
      writeGeneration: 0
    }
    const scheduling = new app.WriteSchedulingOperations(runtime, null)
    const records = new app.BotPersistence(runtime, scheduling)
    const repos = new app.RepoLifecycleOperations(runtime, scheduling)
    const lineage = new app.MetadataLineageOperations(runtime, scheduling, null)
    const projects = new app.ProjectCollectionOperations(runtime, repos, scheduling, lineage)
    async function mutateSchedule(operation) {
      let pending = false
      const result = operation({
        state,
        storageAuthority: 'desktop',
        recordCreated() {},
        flush() {
          pending = true
        }
      })
      assert.ok(pending)
      await commit()
      return result
    }
    const store = {
      getSettings: () => state.settings,
      getBots: () => records.getBots(),
      getBotsIncludingPending: () => records.getBotsIncludingPending(),
      saveBot: (bot) => records.saveBot(bot),
      removeBot: (bot) => records.removeBot(bot),
      getProjectGroups: () => projects.getProjectGroups(),
      createProjectGroup: (input) => projects.createProjectGroup(input),
      getFolderWorkspaces: () => projects.getFolderWorkspaces(),
      updateFolderWorkspace: (id, patch) => projects.updateFolderWorkspace(id, patch),
      async flushPendingOrThrowAsync() {
        assert.ok(runtime.dirtyProfileStateDomains.has('bots'))
        await commit()
        runtime.dirtyProfileStateDomains.clear()
      }
    }
    const deps = {
      getStore: () => store,
      filesystem: app.localBotHomeFilesystem,
      botsRoot: () => botsRoot,
      slackIconsRoot: () => join(userData, 'icons'),
      notifyBotsWritten() {},
      async createFolderWorkspace(input) {
        assert.equal(dirname(input.folderPath), botsRoot)
        return projects.createFolderWorkspace(input)
      },
      async deleteFolderWorkspace(id) {
        const workspace = projects.getFolderWorkspaces().find((item) => item.id === id)
        assert.equal(dirname(workspace.folderPath), botsRoot)
        assert.ok(projects.removeFolderWorkspace(id))
      },
      async deleteBotAutomations(botId) {
        for (const task of app.listAutomations(state)) {
          if (task.bot?.botId === botId)
            await mutateSchedule((ops) => app.deleteAutomation(ops, task.id))
        }
      }
    }
    const bots = new app.BotController(deps)
    const { createPausedSchedule } = app.botShareCreateDeps({
      bots,
      async createAutomation(input) {
        assert.equal(input.enabled, false)
        return mutateSchedule((ops) => app.createAutomation(ops, input))
      }
    })
    return {
      bots,
      createPausedSchedule,
      revision,
      schedules: () => app.listAutomations(state),
      botsRoot: deps.botsRoot,
      filesystem: deps.filesystem,
      store,
      close: () => writer.close()
    }
  } catch (error) {
    if (writer) await writer.abort()
    else authority.close()
    throw error
  }
}
