import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { activeAgentChannel } from '../../shared/agent-channels/agent-channel-launch'
import {
  agentChannelSelectionSettings,
  parseAgentChannelModelId
} from '../../shared/agent-channels/agent-channel-model-selection'
import { randomUUID } from 'node:crypto'
import {
  normalizeAgentChannels,
  normalizeAgentChannelRelay
} from '../../shared/agent-channels/agent-channel-types'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type {
  AgentChannelBalance,
  AgentChannelRelayStatus,
  AgentChannelStats
} from '../../shared/agent-channels/agent-channel-status'
import {
  isAgentChannelAuthStyle,
  isAgentChannelProtocol,
  isRecord,
  normalizeAgentChannelBaseUrl,
  type AgentChannelSettings
} from '../../shared/agent-channels/agent-channel-types'
import {
  listAgentChannelModels,
  probeAgentChannelEndpoints,
  type FetchLike
} from './agent-channel-health'
import { AgentChannelRelay } from './agent-channel-relay'
import { queryAgentChannelBalance } from './agent-channel-balance'
import {
  agentChannelKeyIds,
  clearAgentChannelKeys,
  readAgentChannelKey,
  saveAgentChannelKey
} from './agent-channel-key-store'

function statsPath(): string {
  return join(getAppEnvironment().getPath('userData'), 'agent-channel-stats.json')
}

function isStats(value: unknown): value is AgentChannelStats {
  return isRecord(value) && typeof value.requests === 'number'
}

async function loadStats(): Promise<Record<string, AgentChannelStats>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(statsPath(), 'utf8'))
    if (!isRecord(parsed)) {
      return {}
    }
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([id, stats]) => (isStats(stats) ? [[id, stats]] : []))
    )
  } catch {
    return {}
  }
}

async function saveStats(stats: Record<string, AgentChannelStats>): Promise<void> {
  const path = statsPath()
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.tmp`
  await writeFile(temp, JSON.stringify(stats), 'utf8')
  await rename(temp, path)
}

// Electron's fetch follows Orca's proxy settings, unlike Node's.
let fetchUpstream: FetchLike = (url, init) => fetch(url, init)

export function setAgentChannelFetch(value: FetchLike): void {
  fetchUpstream = value
}
export const fetchAgentChannel: FetchLike = (url, init) => fetchUpstream(url, init)

function modelQueryChannel(query: Record<string, unknown>) {
  const baseUrl = normalizeAgentChannelBaseUrl(query.baseUrl)
  if (!baseUrl || !isAgentChannelProtocol(query.protocol)) {
    return null
  }
  const authStyle = isAgentChannelAuthStyle(query.authStyle) ? query.authStyle : undefined
  return { baseUrl, protocol: query.protocol, ...(authStyle ? { authStyle } : {}) }
}

// Balances are re-read in the background once a status read finds them older than this.
const BALANCE_MAX_AGE_MS = 5 * 60_000

/** Last balance per channel, refreshed lazily so a status poll never waits on the network. */
class BalanceBook {
  private readonly balances = new Map<string, AgentChannelBalance>()
  private readonly pending = new Map<string, Promise<void>>()

  constructor(private readonly store: ChannelStore) {}

  refresh(id: string): Promise<void> {
    const running = this.pending.get(id)
    if (running) {
      return running
    }
    const work = (async () => {
      const channel = (this.store.getSettings().agentChannels ?? []).find((c) => c.id === id)
      const key = channel ? await readAgentChannelKey(id) : null
      if (!channel || !key) {
        this.balances.delete(id)
        return
      }
      this.balances.set(
        id,
        await queryAgentChannelBalance(channel.baseUrl, key, fetchUpstream, Date.now)
      )
    })().finally(() => this.pending.delete(id))
    this.pending.set(id, work)
    return work
  }

  async refreshAll(): Promise<void> {
    const ids = (this.store.getSettings().agentChannels ?? []).map((c) => c.id)
    await Promise.all(ids.map((id) => this.refresh(id)))
  }

  /** Adds known balances to a status and starts refreshing stale ones. */
  attach(status: AgentChannelRelayStatus): AgentChannelRelayStatus {
    const now = Date.now()
    const channels = Object.fromEntries(
      Object.entries(status.channels).map(([id, state]) => {
        const balance = this.balances.get(id)
        if (state.hasKey && (!balance || now - balance.checkedAt > BALANCE_MAX_AGE_MS)) {
          void this.refresh(id).catch(() => undefined)
        }
        return [id, balance ? { ...state, balance } : state]
      })
    )
    return { ...status, channels }
  }
}

function channelSettings(
  settings: Pick<GlobalSettings, 'agentChannels' | 'agentChannelRelay'>
): AgentChannelSettings {
  return { agentChannels: settings.agentChannels, agentChannelRelay: settings.agentChannelRelay }
}

/** Runs the custom-channel relay for this app and serves its Settings IPC. */
type ChannelStore = Pick<
  RuntimeStore,
  'getSettings' | 'onSettingsChanged' | 'updateSettings' | 'runDurableMutation'
>
const services = new Map<ChannelStore, ReturnType<typeof createAgentChannelService>>()

export function agentChannelService(store: ChannelStore) {
  let service = services.get(store)
  if (!service) {
    service = createAgentChannelService(store)
    services.set(store, service)
  }
  return service
}

function createAgentChannelService(store: ChannelStore) {
  getAppEnvironment().onWillQuit(() => {
    void services.get(store)?.close()
  })
  const relay = new AgentChannelRelay({
    fetch: fetchAgentChannel,
    readKey: readAgentChannelKey,
    keyIds: agentChannelKeyIds,
    loadStats,
    saveStats
  })
  let pending = Promise.resolve()
  const apply = (): void => {
    const snapshot = channelSettings(store.getSettings())
    pending = pending.catch(() => undefined).then(() => relay.apply(snapshot))
    void pending.catch((error) =>
      console.warn('[agent-channels] failed to apply relay settings', error)
    )
  }
  const balances = new BalanceBook(store)
  const status = async (): Promise<AgentChannelRelayStatus> => {
    await pending
    return balances.attach(await relay.status())
  }
  apply()
  const unbind = store.onSettingsChanged?.((updates) => {
    if ('agentChannels' in updates || 'agentChannelRelay' in updates) {
      apply()
      agentModelCatalogStore.expireLaunchScopes((agent) => agent === 'claude' || agent === 'codex')
    }
  })
  return {
    ready: async (agent: string, model?: string) => {
      if (parseAgentChannelModelId(model)?.channelId === null) {
        return
      }
      await pending
      if (
        activeAgentChannel(
          agent,
          agentChannelSelectionSettings(agent, channelSettings(store.getSettings()), model)
        )
      ) {
        const current = await relay.status()
        if (!current.running) {
          throw new Error(current.error ?? 'Custom channel relay could not start')
        }
      }
    },
    settings: () => {
      const settings = channelSettings(store.getSettings())
      return {
        ...settings,
        agentChannelRelay: settings.agentChannelRelay
          ? { ...settings.agentChannelRelay, token: '' }
          : undefined
      }
    },
    update: async (patch: { agentChannels?: unknown; agentChannelRelay?: unknown }) => {
      if (!store.updateSettings || !store.runDurableMutation) {
        throw new Error('Host settings are unavailable')
      }
      const priorIds = (store.getSettings().agentChannels ?? []).map((c) => c.id)
      const update = store.updateSettings.bind(store)
      await store.runDurableMutation(() => {
        const before = store.getSettings()
        update(
          {
            ...(patch.agentChannels !== undefined
              ? { agentChannels: normalizeAgentChannels(patch.agentChannels) }
              : {}),
            ...(isRecord(patch.agentChannelRelay)
              ? {
                  agentChannelRelay: normalizeAgentChannelRelay(
                    { ...patch.agentChannelRelay, token: before.agentChannelRelay?.token },
                    randomUUID
                  )
                }
              : {})
          },
          { notifyListeners: true }
        )
        return {
          value: undefined,
          rollback: () => update(channelSettings(before), { notifyListeners: true })
        }
      })
      const currentIds = new Set((store.getSettings().agentChannels ?? []).map((c) => c.id))
      await clearAgentChannelKeys(priorIds.filter((id) => !currentIds.has(id)))
      await pending
    },
    close: async () => {
      unbind?.()
      await pending.catch(() => undefined)
      await relay.dispose()
      services.delete(store)
    },
    getStatus: status,
    refreshBalance: async (id: unknown) => {
      await (typeof id === 'string' ? balances.refresh(id) : balances.refreshAll())
      return status()
    },
    saveKey: async (id: unknown, key: unknown) => {
      if (typeof id !== 'string') {
        throw new Error('Channel id must be a string')
      }
      await saveAgentChannelKey(id, key)
      agentModelCatalogStore.expireLaunchScopes((agent) => agent === 'claude' || agent === 'codex')
      relay.clearCooldown(id)
      void balances.refresh(id).catch(() => undefined)
      return status()
    },
    clearKey: async (id: unknown) => {
      if (typeof id !== 'string') {
        throw new Error('Channel id must be a string')
      }
      await clearAgentChannelKeys([id])
      agentModelCatalogStore.expireLaunchScopes((agent) => agent === 'claude' || agent === 'codex')
      return status()
    },
    test: async (id: unknown) => {
      if (typeof id !== 'string') {
        throw new Error('Channel id must be a string')
      }
      await relay.test(id)
      return status()
    },
    probeEndpoints: async (urls: unknown) => {
      const valid = Array.isArray(urls)
        ? urls.flatMap((url) => {
            const normalized = normalizeAgentChannelBaseUrl(url)
            return normalized ? [normalized] : []
          })
        : []
      return probeAgentChannelEndpoints(valid.slice(0, 16), fetchUpstream, Date.now)
    },
    listModels: async (query: unknown) => {
      const channel = isRecord(query) ? modelQueryChannel(query) : null
      if (!channel) {
        throw new Error('Enter a valid base URL first')
      }
      const typed = isRecord(query) && typeof query.key === 'string' ? query.key.trim() : ''
      const saved =
        isRecord(query) && typeof query.channelId === 'string'
          ? await readAgentChannelKey(query.channelId)
          : null
      const key = typed || saved
      if (!key) {
        throw new Error('Enter the API key first')
      }
      return listAgentChannelModels(channel, key, fetchUpstream)
    },
    resetStats: async (id: unknown) => {
      relay.resetStats(typeof id === 'string' ? id : undefined)
      return status()
    }
  }
}
