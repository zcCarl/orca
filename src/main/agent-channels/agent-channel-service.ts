import { app, ipcMain, net } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Store } from '../persistence/loading-store/store'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { AgentChannelStats } from '../../shared/agent-channels/agent-channel-status'
import {
  isRecord,
  type AgentChannelSettings
} from '../../shared/agent-channels/agent-channel-types'
import { AgentChannelRelay } from './agent-channel-relay'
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

function channelSettings(settings: GlobalSettings): AgentChannelSettings {
  return { agentChannels: settings.agentChannels, agentChannelRelay: settings.agentChannelRelay }
}

/** Runs the custom-channel relay for this app and serves its Settings IPC. */
export function startAgentChannelService(store: Store): void {
  const relay = new AgentChannelRelay({
    // Electron's fetch follows Orca's proxy settings, unlike Node's.
    fetch: (url, init) => net.fetch(url, init),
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

  ipcMain.handle('agentChannels:getStatus', () => relay.status())
  ipcMain.handle('agentChannels:saveKey', async (_event, id: unknown, key: unknown) => {
    if (typeof id !== 'string') {
      throw new Error('Channel id must be a string')
    }
    await saveAgentChannelKey(id, key)
    relay.clearCooldown(id)
    return relay.status()
  })
  ipcMain.handle('agentChannels:clearKey', async (_event, id: unknown) => {
    if (typeof id !== 'string') {
      throw new Error('Channel id must be a string')
    }
    await clearAgentChannelKeys([id])
    return relay.status()
  })
  ipcMain.handle('agentChannels:test', async (_event, id: unknown) => {
    if (typeof id !== 'string') {
      throw new Error('Channel id must be a string')
    }
    await relay.test(id)
    return relay.status()
  })
  ipcMain.handle('agentChannels:resetStats', (_event, id: unknown) => {
    relay.resetStats(typeof id === 'string' ? id : undefined)
    return relay.status()
  })
}
