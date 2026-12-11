import { ipcRenderer } from 'electron'
import type {
  AgentChannelEndpointProbe,
  AgentChannelModelQuery,
  AgentChannelRelayStatus
} from '../../../shared/agent-channels/agent-channel-status'

export type AgentChannelsApi = {
  getStatus: () => Promise<AgentChannelRelayStatus>
  saveKey: (id: string, key: string) => Promise<AgentChannelRelayStatus>
  clearKey: (id: string) => Promise<AgentChannelRelayStatus>
  test: (id: string) => Promise<AgentChannelRelayStatus>
  resetStats: (id?: string) => Promise<AgentChannelRelayStatus>
  /** Re-reads the provider balance of one channel, or of all channels. */
  refreshBalance: (id?: string) => Promise<AgentChannelRelayStatus>
  probeEndpoints: (urls: string[]) => Promise<AgentChannelEndpointProbe[]>
  listModels: (query: AgentChannelModelQuery) => Promise<string[]>
}

export const agentChannelsApi: AgentChannelsApi = {
  getStatus: () => ipcRenderer.invoke('agentChannels:getStatus'),
  saveKey: (id, key) => ipcRenderer.invoke('agentChannels:saveKey', id, key),
  clearKey: (id) => ipcRenderer.invoke('agentChannels:clearKey', id),
  test: (id) => ipcRenderer.invoke('agentChannels:test', id),
  resetStats: (id) => ipcRenderer.invoke('agentChannels:resetStats', id),
  refreshBalance: (id) => ipcRenderer.invoke('agentChannels:refreshBalance', id),
  probeEndpoints: (urls) => ipcRenderer.invoke('agentChannels:probeEndpoints', urls),
  listModels: (query) => ipcRenderer.invoke('agentChannels:listModels', query)
}
