import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { setSecretStore, _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import type { AgentChannelSettings } from '../../shared/agent-channels/agent-channel-types'
import { createAgentModelCatalogService } from '../native-chat/agent-model-catalog/agent-model-catalog-service'
import { AgentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { AgentModelCatalogProbe } from '../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import { withAgentChannelCatalog } from './agent-channel-model-catalog'
import { setAgentChannelFetch } from './agent-channel-service'
import { readAgentChannelKey, saveAgentChannelKey } from './agent-channel-key-store'

const home = vi.hoisted(() => ({ path: '' }))
vi.mock('node:os', async (original) => ({
  ...(await original<typeof Os>()),
  homedir: () => home.path
}))

it('admits saved channel models under their own scope and preserves unreadable credentials', async () => {
  home.path = await mkdtemp(join(tmpdir(), 'orca-channel-catalog-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (value) => value.toString(),
    describeProtectionGap: () => null
  })
  const settings: AgentChannelSettings = {
    agentChannels: [
      {
        id: 'a',
        name: 'A',
        enabled: true,
        protocol: 'openai',
        baseUrl: 'https://fixture.test',
        models: { main: 'custom-one' }
      }
    ],
    agentChannelRelay: {
      enabled: true,
      token: 'fixture-token',
      port: 15799,
      mode: 'manual',
      pinned: { openai: 'a' },
      cooldownSeconds: 60
    }
  }
  settings.agentChannels!.push({
    id: 'b',
    name: 'B',
    enabled: true,
    protocol: 'openai',
    baseUrl: 'https://b.fixture.test',
    models: { main: 'custom-one' }
  })
  const official = {
    origin: 'probe' as const,
    models: [{ id: 'custom-one', label: 'Official model', isDefault: true, efforts: [] }]
  }
  const original: AgentModelCatalogProbe = Object.assign(async () => official, {
    resolve: async () => ({
      identity: 'official',
      run: async () => official
    })
  })
  const probe = withAgentChannelCatalog('codex', original, () => settings)
  const store = new AgentModelCatalogStore()
  const service = createAgentModelCatalogService({
    store,
    getRecord: () => undefined,
    getConversation: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({ variable: 'CODEX_HOME', path: home.path }),
    probes: { codex: probe },
    listingNamesConfiguredModel: new Set(['codex'])
  })
  setAgentChannelFetch(async () => new Response('', { status: 404 }))
  try {
    await Promise.all([
      saveAgentChannelKey('a', 'fixture-a'),
      saveAgentChannelKey('b', 'fixture-b')
    ])
    expect(await readAgentChannelKey('a')).toBe('fixture-a')
    expect(await readAgentChannelKey('b')).toBe('fixture-b')
    const first = await service.read({
      agent: 'codex',
      workspacePath: home.path,
      waitForListing: true,
      verifiedOnly: true
    })
    expect(first).toMatchObject({
      origin: 'probe',
      models: [
        { id: 'orca-channel::custom-one', isDefault: false, channel: { id: null } },
        { id: 'orca-channel:a:custom-one', isDefault: true, channel: { id: 'a', name: 'A' } },
        { id: 'orca-channel:b:custom-one', isDefault: false, channel: { id: 'b', name: 'B' } }
      ]
    })
    settings.agentChannels![0] = { ...settings.agentChannels![0], models: { main: 'custom-two' } }
    store.expireLaunchScopes((agent) => agent === 'codex')
    const second = await service.read({
      agent: 'codex',
      workspacePath: home.path,
      waitForListing: true,
      verifiedOnly: true
    })
    expect(second).toMatchObject({
      origin: 'probe',
      models: [
        { id: 'orca-channel::custom-one', isDefault: false },
        { id: 'orca-channel:a:custom-two', isDefault: true },
        { id: 'orca-channel:b:custom-one', isDefault: false }
      ]
    })
    if (second.origin !== 'unknown') {
      expect(second.models.map((model) => model.id)).toEqual([
        'orca-channel::custom-one',
        'orca-channel:a:custom-two',
        'orca-channel:b:custom-one'
      ])
    }
    const unavailableOfficial = withAgentChannelCatalog(
      'codex',
      async () => {
        throw new Error('Official account unavailable')
      },
      () => settings
    )
    expect(await unavailableOfficial({ variable: 'CODEX_HOME', path: home.path })).toMatchObject({
      complete: true,
      accountKnown: true,
      models: [{ id: 'orca-channel:a:custom-two' }, { id: 'orca-channel:b:custom-one' }]
    })
    const path = join(home.path, '.orca', 'agent-channel-keys.enc')
    await writeFile(path, 'unreadable-original-credentials')
    await expect(saveAgentChannelKey('a', 'replacement')).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe('unreadable-original-credentials')
  } finally {
    await service.stop()
    setAgentChannelFetch((url, init) => fetch(url, init))
    _resetSecretStoreForTests()
    await rm(home.path, { recursive: true, force: true })
  }
})
