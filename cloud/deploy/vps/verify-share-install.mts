import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openBotProfile } from './verify-bot-profile.mts'

async function checkBotRollback(app, root, service, review) {
  const snapshot = async (profile) =>
    JSON.parse(
      JSON.stringify({
        bots: profile.bots.list(),
        schedules: profile.schedules(),
        folders: profile.store.getFolderWorkspaces(),
        groups: profile.store.getProjectGroups(),
        files: (await readdir(profile.botsRoot(), { recursive: true })).sort()
      })
    )
  const profile = await openBotProfile(app, root)
  let before
  try {
    before = await snapshot(profile)
    assert.ok(before.bots.length > 0)
    await assert.rejects(
      app.createBotFromShare(
        {
          ...profile,
          reviewed: (id) => service.reviewed(id),
          async createPausedSchedule(bot, schedule) {
            await profile.createPausedSchedule(bot, schedule)
            assert.ok(
              profile
                .schedules()
                .some((item) => item.bot?.botId === bot.id && item.enabled === false)
            )
            throw new Error('synthetic_after_schedule_commit')
          }
        },
        {
          name: 'Interrupted copy',
          agent: 'claude',
          fromShare: { reviewId: review.reviewId, toolIds: ['docs'] }
        }
      ),
      { message: 'synthetic_after_schedule_commit' }
    )
    assert.deepEqual(await snapshot(profile), before)
  } finally {
    await profile.close()
  }
  const reopened = await openBotProfile(app, root)
  try {
    assert.ok(reopened.revision > profile.revision)
    assert.deepEqual(await snapshot(reopened), before)
    console.log(
      'OK: failure after paused schedule commit / BotController rollback / prior bot, tools, workspace and schedules preserved after SQLite reopen'
    )
  } finally {
    await reopened.close()
  }
}

export function botInstaller(app, root) {
  const homes = []
  let previous
  return async (service, review, { pkg }) => {
    if (previous) await assert.rejects(previous(), { message: 'bot_share_updated' })
    const source = {
      shareId: review.shareId,
      versionId: review.versionId,
      packageId: pkg.version.packageId
    }
    if (homes.length === 1) await checkBotRollback(app, root, service, review)
    const profile = await openBotProfile(app, root, homes.length === 0)
    const selected = homes.length !== 1
    let made
    try {
      const install = (name) =>
        app.createBotFromShare(
          {
            ...profile,
            reviewed: (id) => service.reviewed(id)
          },
          {
            name,
            agent: 'claude',
            fromShare: { reviewId: review.reviewId, toolIds: selected ? ['docs'] : [] }
          }
        )
      if (homes.length) {
        const entries = await readdir(profile.botsRoot())
        await assert.rejects(install('Synthetic'), { message: 'bot_name_taken' })
        assert.deepEqual(await readdir(profile.botsRoot()), entries)
        assert.equal(profile.bots.list().length, homes.length)
        assert.equal(profile.store.getFolderWorkspaces().length, homes.length)
      }
      made = await install(homes.length ? `Synthetic ${homes.length + 1}` : 'Synthetic')
    } finally {
      await profile.close()
    }
    const reopened = await openBotProfile(app, root)
    try {
      assert.ok(reopened.revision > profile.revision)
      const list = reopened.bots.list()
      const schedules = reopened.schedules()
      assert.equal(schedules.length, list.length)
      assert.equal(list.length, homes.length + 1)
      const groups = reopened.store.getProjectGroups()
      const folders = reopened.store.getFolderWorkspaces()
      assert.equal(groups.length, 1)
      assert.equal(groups[0].parentPath, reopened.botsRoot())
      assert.equal(folders.length, list.length)
      for (const key of ['id', 'folder', 'folderWorkspaceId', 'name']) {
        assert.equal(new Set(list.map((bot) => bot[key])).size, list.length)
      }
      for (const copy of [...homes, { id: made.id, source, selected }]) {
        const record = list.find((bot) => bot.id === copy.id)
        assert.ok(record)
        for (const [key, value] of Object.entries(copy.source))
          assert.equal(record.sharedFrom[key], value)
        const workspace = folders.find((folder) => folder.id === record.folderWorkspaceId)
        assert.equal(workspace.projectGroupId, groups[0].id)
        assert.equal(workspace.folderPath, join(reopened.botsRoot(), record.folder))
        const schedule = schedules.find((item) => item.bot?.botId === record.id)
        assert.ok(schedule)
        assert.equal(schedule.enabled, false)
        assert.equal(schedule.bot.resultsTo, 'chat')
        assert.equal(schedule.bot.runsIn, 'new')
        assert.equal(schedule.timezone, 'UTC')
        assert.equal(schedule.prompt, 'Summarize the example')
        const setup = JSON.parse(
          await readFile(join(workspace.folderPath, app.BOT_SHARED_SETUP_FILE), 'utf8')
        )
        assert.deepEqual(setup.schedulesOff, ['Daily summary'])
        assert.deepEqual(setup.connectors, ['slack'])
        assert.deepEqual(setup.toolsToSignIn, copy.selected ? ['docs'] : [])
        const tools = readFile(app.botToolsPath(workspace.folderPath), 'utf8')
        if (copy.selected) {
          assert.deepEqual(JSON.parse(await tools).servers, [
            { name: 'docs', url: 'https://docs.example.test/mcp' }
          ])
        } else await assert.rejects(tools, { code: 'ENOENT' })
      }
    } finally {
      await reopened.close()
    }
    const soul = join(profile.botsRoot(), made.folder, 'SOUL.md')
    assert.equal(await readFile(soul, 'utf8'), pkg.text)
    for (const home of homes) assert.equal(await readFile(home.path, 'utf8'), home.text)
    const text = `Edited copy ${homes.length}`
    await writeFile(soul, text)
    homes.push({ path: soul, text, id: made.id, source, selected })
    previous = () => service.reviewed(review.reviewId)
    if (homes.length === 3)
      console.log(
        'OK: BotController / SQLite worker writes and three reopens / selected tools only / paused schedules to chat / stale review and duplicate name rejected / distinct copies and edits preserved'
      )
  }
}

export async function verifySkillInstall(app, root, { version, grant }, { format, pkg, status }) {
  const bundle = format === 'bundle'
  const stateDirectory = join(root, format, 'state')
  const homeDirectory = join(root, format, 'home')
  const folder = join(root, format, 'folder')
  await mkdir(homeDirectory, { recursive: true })
  await mkdir(folder, { recursive: true })
  const skills = join(await realpath(bundle ? folder : homeDirectory), '.agents', 'skills')
  const target = join(skills, 'example')
  const file = join(target, 'SKILL.md')
  const receipt = () => app.readSkillInstallReceipt(join(stateDirectory, 'skill-installs'), target)
  const before = await receipt()
  const edited = 'Local edits must survive\n'
  if (status === 'conflict') await writeFile(file, edited)
  const deps = {
    authority: {
      environmentId: 'synthetic',
      homeDirectory,
      resolveWorktree: async () => null,
      resolveFolderWorkspace: async (id) =>
        id === 'synthetic-folder' ? { id, path: folder } : null
    },
    stateDirectory,
    allowedDownloadOrigins: app.skillPackageDownloadOrigins(false),
    requireHttps: true,
    fetcher: globalThis.fetch,
    detectProviders: async () => []
  }
  assert.equal(version.packageId, pkg.version.packageId)
  assert.equal(version.archiveSha256, pkg.archiveSha256)
  const { packageId, versionId, archiveSha256, compressedBytes, manifest, packageDigest } = version
  const identity = { packageId, versionId, archiveSha256, compressedBytes }
  const request = {
    operationId: randomUUID(),
    ingress: { kind: 'download-grant', url: grant.url, expiresAt: grant.expiresAt }
  }
  const outcome = bundle
    ? await app.executeSkillBundleInstallRequest(
        {
          ...request,
          package: { ...identity, bundleDigest: manifest.bundleDigest },
          selectedSkillIds: manifest.skills.map((s) => s.id),
          destination: { scope: 'workspace', folderWorkspaceId: 'synthetic-folder' },
          conflictDecisions: manifest.skills.map((s) => ({
            skillId: s.id,
            resolution: 'replace-unmodified'
          }))
        },
        deps
      )
    : await app.executeSkillInstallRequest(
        {
          ...request,
          package: { ...identity, packageDigest },
          destination: { scope: 'global' },
          conflictResolution: 'replace-unmodified'
        },
        deps
      )
  if (bundle) {
    assert.equal(outcome.status, status === 'conflict' ? 'partial' : 'complete')
    assert.equal(outcome.skills.length, 2)
    const other = outcome.skills.find((s) => s.name === 'companion')
    assert.equal(other.status, status === 'installed' ? 'installed' : 'updated')
    const companionPath = join(skills, 'companion')
    assert.equal(await readFile(join(companionPath, 'SKILL.md'), 'utf8'), pkg.companion)
    const otherReceipt = await app.readSkillInstallReceipt(
      join(stateDirectory, 'skill-installs'),
      companionPath
    )
    assert.equal(otherReceipt.versionId, versionId)
    assert.equal(otherReceipt.archiveSha256, archiveSha256)
    assert.equal(
      otherReceipt.packageDigest,
      manifest.skills.find((s) => s.name === 'companion').digest
    )
    assert.equal(otherReceipt.bundleDigest, manifest.bundleDigest)
  }
  const result = bundle ? outcome.skills.find((s) => s.name === 'example') : outcome
  assert.equal(
    result.status,
    bundle && status === 'conflict' ? 'kept-local' : status,
    result.errorCategory
  )
  const saved = await receipt()
  if (status === 'conflict') {
    assert.equal(result.conflict.kind, 'modified')
    assert.equal(await readFile(file, 'utf8'), edited)
    assert.deepEqual(saved, before)
    console.log(
      `OK: ${format} desktop install / upgrade / rollback / local edits and receipt preserved`
    )
    return
  }
  assert.equal(await readFile(file, 'utf8'), pkg.text)
  assert.equal(saved.versionId, versionId)
  assert.equal(saved.packageId, packageId)
  assert.equal(saved.archiveSha256, archiveSha256)
  assert.equal(
    saved.packageDigest,
    bundle ? manifest.skills.find((s) => s.name === 'example').digest : packageDigest
  )
  if (bundle) assert.equal(saved.bundleDigest, manifest.bundleDigest)
  assert.equal(saved.scope, bundle ? 'workspace' : 'global')
  assert.equal(saved.hostIdentity, 'synthetic')
  if (status === 'updated') assert.notEqual(saved.packageDigest, before.packageDigest)
}
