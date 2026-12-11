import { ipcRenderer } from 'electron'
import type { AgentChannelRelayStatus } from '../../../shared/agent-channels/agent-channel-status'

export type AgentChannelsApi = {
  getStatus: () => Promise<AgentChannelRelayStatus>
  saveKey: (id: string, key: string) => Promise<AgentChannelRelayStatus>
  clearKey: (id: string) => Promise<AgentChannelRelayStatus>
  test: (id: string) => Promise<AgentChannelRelayStatus>
  resetStats: (id?: string) => Promise<AgentChannelRelayStatus>
}

export const agentChannelsApi: AgentChannelsApi = {
  getStatus: () => ipcRenderer.invoke('agentChannels:getStatus'),
  saveKey: (id, key) => ipcRenderer.invoke('agentChannels:saveKey', id, key),
  clearKey: (id) => ipcRenderer.invoke('agentChannels:clearKey', id),
  test: (id) => ipcRenderer.invoke('agentChannels:test', id),
  resetStats: (id) => ipcRenderer.invoke('agentChannels:resetStats', id)
}
