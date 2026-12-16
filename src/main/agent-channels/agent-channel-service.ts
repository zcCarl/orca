import { channelKeyId } from '../../shared/agent-channels/channel-provider'
import { ChannelReceipts } from './channel-receipts'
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
import { loadStats, saveStats } from './agent-channel-stats-store'
import { dirname, join } from 'node:path'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { AgentChannelRelayStatus } from '../../shared/agent-channels/agent-channel-status'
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
import { BalanceBook } from './agent-channel-balance-book'
import {
  agentChannelKeyIds,
  clearAgentChannelKeys,
  readAgentChannelKey,
  saveAgentChannelKey
} from './agent-channel-key-store'

function statsPath(): string {
  return join(getAppEnvironment().getPath('userData'), 'agent-channel-stats.json')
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
  const receipts = new ChannelReceipts(dirname(statsPath()))
  const relay = new AgentChannelRelay({
    recordResponse: (channel, id) => receipts.record(channel, id),
    fetch: fetchAgentChannel,
    readKey: readAgentChannelKey,
    keyIds: agentChannelKeyIds,
    loadStats: () => loadStats(statsPath()),
    saveStats: (stats) => saveStats(statsPath(), stats)
  })
  let pending = Promise.resolve()
  const apply = (): void => {
    const snapshot = channelSettings(store.getSettings())
    receipts.names(snapshot.agentChannels ?? [])
    pending = pending.catch(() => undefined).then(() => relay.apply(snapshot))
    void pending.catch((error) =>
      console.warn('[agent-channels] failed to apply relay settings', error)
    )
  }
  const balances = new BalanceBook(store, fetchAgentChannel)
  const status = async (): Promise<AgentChannelRelayStatus> => {
    await pending
    return balances.attach(await relay.status())
  }
  apply()
  const unbind = store.onSettingsChanged?.((updates) => {
    if ('agentChannels' in updates || 'agentChannelRelay' in updates) {
      apply()
      agentModelCatalogStore.expireLaunchScopes(
        (agent) => agent === 'claude' || agent === 'codex' || agent === 'antigravity'
      )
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
      if (Array.isArray(patch.agentChannels)) {
        const rows = normalizeAgentChannels(patch.agentChannels)
        if (rows.length !== patch.agentChannels.length) {
          throw new Error('Invalid or duplicate channel')
        }
        const owners = new Map<string, string>()
        for (const row of rows) {
          const slot = channelKeyId(row)
          const owner = row.provider ? `provider:${row.provider.id}` : `channel:${row.id}`
          if (owners.has(slot) && owners.get(slot) !== owner) {
            throw new Error('Duplicate channel credential reference')
          }
          owners.set(slot, owner)
          const old = store.getSettings().agentChannels?.find((c) => c.id === row.id)
          if (
            old &&
            !row.provider &&
            (old.provider || new URL(old.baseUrl).origin !== new URL(row.baseUrl).origin)
          ) {
            throw new Error('A new origin requires a new channel')
          }
          if (
            row.provider &&
            !row.provider.override &&
            new URL(row.provider.baseUrl).origin !== new URL(row.baseUrl).origin
          ) {
            throw new Error('A different origin requires a separate key')
          }
        }
      }
      const priorIds = (store.getSettings().agentChannels ?? []).map(channelKeyId)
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
      const currentIds = new Set((store.getSettings().agentChannels ?? []).map(channelKeyId))
      await clearAgentChannelKeys(priorIds.filter((id) => !currentIds.has(id)))
      await pending
    },
    close: async () => {
      unbind?.()
      await pending.catch(() => undefined)
      await relay.dispose()
      await receipts.flush()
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
      agentModelCatalogStore.expireLaunchScopes(
        (agent) => agent === 'claude' || agent === 'codex' || agent === 'antigravity'
      )
      relay.clearCooldown(id)
      void balances.refresh(id).catch(() => undefined)
      return status()
    },
    clearKey: async (id: unknown) => {
      if (typeof id !== 'string') {
        throw new Error('Channel id must be a string')
      }
      await clearAgentChannelKeys([id])
      agentModelCatalogStore.expireLaunchScopes(
        (agent) => agent === 'claude' || agent === 'codex' || agent === 'antigravity'
      )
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
      const row = store
        .getSettings()
        .agentChannels?.find((c) => isRecord(query) && c.id === query.channelId)
      const saved =
        row &&
        row.protocol === channel.protocol &&
        new URL(row.baseUrl).origin === new URL(channel.baseUrl).origin &&
        isRecord(query) &&
        typeof query.channelId === 'string'
          ? await readAgentChannelKey(channelKeyId(row))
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
