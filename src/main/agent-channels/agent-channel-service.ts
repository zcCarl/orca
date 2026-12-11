import { app, ipcMain, net } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Store } from '../persistence/loading-store/store'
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
  return join(app.getPath('userData'), 'agent-channel-stats.json')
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
const fetchUpstream: FetchLike = (url, init) => net.fetch(url, init)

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

  constructor(private readonly store: Store) {}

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

function channelSettings(settings: GlobalSettings): AgentChannelSettings {
  return { agentChannels: settings.agentChannels, agentChannelRelay: settings.agentChannelRelay }
}

/** Runs the custom-channel relay for this app and serves its Settings IPC. */
export function startAgentChannelService(store: Store): void {
  const relay = new AgentChannelRelay({
    fetch: fetchUpstream,
    readKey: readAgentChannelKey,
    keyIds: agentChannelKeyIds,
    loadStats,
    saveStats
  })
  const apply = (): void => {
    void relay.apply(channelSettings(store.getSettings())).catch((error) => {
      console.warn('[agent-channels] failed to apply relay settings', error)
    })
  }
  const balances = new BalanceBook(store)
  const status = async (): Promise<AgentChannelRelayStatus> => balances.attach(await relay.status())
  apply()
  store.onSettingsChanged((updates) => {
    if ('agentChannels' in updates || 'agentChannelRelay' in updates) {
      apply()
    }
    if ('agentChannels' in updates) {
      const ids = new Set((store.getSettings().agentChannels ?? []).map((c) => c.id))
      void clearAgentChannelKeys(null, ids).catch((error) =>
        console.warn('[agent-channels] failed to drop removed channel keys', error)
      )
    }
  })
  app.once('will-quit', () => {
    void relay.dispose()
  })

  ipcMain.handle('agentChannels:getStatus', () => status())
  ipcMain.handle('agentChannels:refreshBalance', async (_event, id: unknown) => {
    await (typeof id === 'string' ? balances.refresh(id) : balances.refreshAll())
    return status()
  })
  ipcMain.handle('agentChannels:saveKey', async (_event, id: unknown, key: unknown) => {
    if (typeof id !== 'string') {
      throw new Error('Channel id must be a string')
    }
    await saveAgentChannelKey(id, key)
    relay.clearCooldown(id)
    void balances.refresh(id).catch(() => undefined)
    return status()
  })
  ipcMain.handle('agentChannels:clearKey', async (_event, id: unknown) => {
    if (typeof id !== 'string') {
      throw new Error('Channel id must be a string')
    }
    await clearAgentChannelKeys([id])
    return status()
  })
  ipcMain.handle('agentChannels:test', async (_event, id: unknown) => {
    if (typeof id !== 'string') {
      throw new Error('Channel id must be a string')
    }
    await relay.test(id)
    return status()
  })
  ipcMain.handle('agentChannels:probeEndpoints', (_event, urls: unknown) => {
    const valid = Array.isArray(urls)
      ? urls.flatMap((url) => {
          const normalized = normalizeAgentChannelBaseUrl(url)
          return normalized ? [normalized] : []
        })
      : []
    return probeAgentChannelEndpoints(valid.slice(0, 16), fetchUpstream, Date.now)
  })
  ipcMain.handle('agentChannels:listModels', async (_event, query: unknown) => {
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
  })
  ipcMain.handle('agentChannels:resetStats', (_event, id: unknown) => {
    relay.resetStats(typeof id === 'string' ? id : undefined)
    return status()
  })
}
