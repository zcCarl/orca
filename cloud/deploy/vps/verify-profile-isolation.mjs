import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'

const [, , bundle, namespace] = process.argv
assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
assert.equal(dirname(bundle), process.cwd())
assert(basename(process.cwd()).startsWith('private-instance-'))
assert.match(namespace, /^[0-9a-f]{16}$/)
const client = createRequire(import.meta.url)(bundle)
const profileId = 'same-local-profile'
function paths(root) {
  return {
    profileId,
    dataFile: client.getOrcaProfileDataFile(profileId, root),
    databaseFile: client.getOrcaProfileStateDatabaseFile(profileId, root)
  }
}

function initializeProfile(root, state, fromJson) {
  const target = paths(root)
  const serializedState = JSON.stringify(state)
  assert(!existsSync(target.databaseFile))
  assert(!existsSync(target.dataFile))
  if (fromJson) {
    mkdirSync(dirname(target.dataFile), { recursive: true })
    writeFileSync(target.dataFile, serializedState, { flag: 'wx' })
  }
  const { authority } = client.migrateProfileStateToSqlite({
    ...target,
    serializedState,
    expectedLegacyJson: fromJson ? serializedState : undefined
  })
  try {
    assert.deepEqual(JSON.parse(authority.readSerializedState()), JSON.parse(serializedState))
  } finally {
    authority.close()
  }
}

function reopenProfile(root) {
  const authority = new client.ProfileStateSqliteAuthority(paths(root).databaseFile, profileId)
  try {
    return JSON.parse(authority.readSerializedState())
  } finally {
    authority.close()
  }
}

function snapshot(root) {
  const dir = dirname(paths(root).databaseFile)
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((file) => [file, readFileSync(file)])
}
const folder = `orca-private-${namespace}`
const integrations = resolve('.' + folder)
const legacyTokens = resolve('.orca')
assert.equal(client.orcadCredentialRoot(), integrations)
assert.equal(client.getWorkspaceTokenPath('legacy'), join(integrations, 'linear-token.enc'))
assert.equal(client.getJiraTokenDir(), join(integrations, 'jira-tokens'))
assert.equal(client.getBitbucketSecretPath(), join(integrations, 'bitbucket-credential.enc'))
assert.equal(
  client.defaultTelegramCredentialStorePath(),
  join(integrations, 'telegram', 'bots.enc')
)
assert.equal(client.defaultTelegramStatePath(), join(integrations, 'telegram', 'state.json'))
assert.equal(client.defaultLarkCredentialStorePath(), join(integrations, 'lark', 'apps.enc'))
assert.equal(
  dirname(client.botToolCredentialsPath('synthetic')),
  join(integrations, 'bot-tool-credentials')
)
assert.equal(client.miniMaxApiKeyEnvelopeFile().path, join(integrations, 'minimax-api-key.enc'))
mkdirSync(join(legacyTokens, 'google', 'accounts'), { recursive: true })
const originalToken = join(legacyTokens, 'linear-token.enc')
writeFileSync(originalToken, 'synthetic legacy marker', { flag: 'wx' })
writeFileSync(
  join(
    legacyTokens,
    'google',
    'accounts',
    Buffer.from('legacy@example.test').toString('base64url') + '.enc'
  ),
  'synthetic',
  { flag: 'wx' }
)
assert.deepEqual(await client.listGoogleAccounts(), [])
assert.deepEqual(await client.migratePlaintextCredentials({}), { sealed: 0, failed: 0 })
assert.equal(readFileSync(originalToken, 'utf8'), 'synthetic legacy marker')
console.log(
  'OK: instance-specific host key, integrations and channel state / legacy migration skipped'
)
const old = resolve('legacy')
const home = join(old, folder)
const dev = resolve('dev', folder)
const legacyState = client.buildProfileStateCutoverFixture(old)
initializeProfile(old, legacyState, true)
const before = snapshot(old)
assert.equal(readFileSync(paths(old).databaseFile).subarray(0, 16).toString(), 'SQLite format 3\0')
const files = {
  'projects.json': '[{"name":"old-project","folder":"not-git"}]',
  'history.jsonl': '{"text":"old-chat"}\n',
  'channels.json': '["stable","rc","hourly"]',
  'orca-runtime.json': '{"runtimeId":"legacy"}',
  'private-cloud/previous.json': '{"instance":"unrelated"}'
}
for (const [name, content] of Object.entries(files)) {
  mkdirSync(dirname(join(old, name)), { recursive: true })
  writeFileSync(join(old, name), content, { flag: 'wx' })
}
const env = process.env
assert.equal(client.getDefaultUserDataPath('win32'), resolve('appdata', folder))
assert.equal(client.getDefaultUserDataPath('linux'), resolve('config', folder))
assert.equal(
  client.getDefaultUserDataPath('darwin', process.cwd()),
  resolve('Library', 'Application Support', folder)
)
assert.equal(client.resolveUserDataPath(), resolve('xdg', 'Orca', folder))
env.ORCA_DEV_USER_DATA_PATH = 'dev'
env.ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT = '1'
assert.equal(client.getDefaultUserDataPath(), dev)
assert.equal(client.resolveLaunchUserDataPath(), dev)
assert.equal(client.privateUserDataOverride(env, false), undefined)
env.ORCA_USER_DATA_PATH = 'legacy'
env.ORCA_USER_DATA = 'legacy'
for (const isDev of [true, false]) {
  env.ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT = isDev ? '1' : '0'
  assert.equal(client.privateUserDataOverride(env, isDev), home)
  assert.equal(client.getDefaultUserDataPath(), home)
  assert.equal(client.resolveLaunchUserDataPath(), home)
  assert.equal(client.resolveUserDataPath(), home)
  assert.equal(client.tryReadMetadata(client.getDefaultUserDataPath()), null)
  const pinned = client.pinServeUserDataPath([], env, home)
  assert.equal(client.resolveLaunchUserDataPath(pinned.env), home)
  assert.equal(
    client.checkServeUserDataPath({
      isServeMode: true,
      userDataPath: home,
      env: { ...pinned.env }
    }),
    null
  )
  assert.match(
    client.checkServeUserDataPath({ isServeMode: true, userDataPath: old, env: { ...pinned.env } }),
    /refusing/
  )
}
mkdirSync(home)
writeFileSync(join(home, 'orca-runtime.json'), '{"runtimeId":"private"}', { flag: 'wx' })
env.ORCA_USER_DATA_PATH = join('legacy', folder) + '/.'
assert.equal(client.tryReadMetadata(client.getDefaultUserDataPath()).runtimeId, 'private')
assert.equal(client.tryReadMetadata(old).runtimeId, 'legacy')
const fresh = client.getDefaultPersistedState(home)
initializeProfile(client.getDefaultUserDataPath(), fresh, false)
assert.deepEqual(reopenProfile(client.resolveUserDataPath()), JSON.parse(JSON.stringify(fresh)))
assert.notDeepEqual(fresh, legacyState)
assert.deepEqual(snapshot(old), before)
assert.deepEqual(reopenProfile(old), JSON.parse(JSON.stringify(legacyState)))
console.log(
  'OK: legacy JSON to SQLite / same local profile ID in fresh namespace / reopen both / original database and export unchanged'
)
for (const [name, content] of Object.entries(files))
  assert.equal(readFileSync(join(old, name), 'utf8'), content)
console.log(
  'OK: isolated old profile / dev and packaged overrides / CLI metadata / serve fence / orcad / original bytes preserved'
)
