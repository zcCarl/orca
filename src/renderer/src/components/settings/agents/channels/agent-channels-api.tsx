import { createContext, useContext } from 'react'
import type { AgentChannelsApi } from '../../../../../../preload/api/agent-channels/agent-channels-bridge'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

export function createHostAgentChannelsApi(target: RuntimeClientTarget): AgentChannelsApi {
  const call = <T,>(name: string, params?: unknown) =>
    callRuntimeRpc<T>(target, `settings.agentChannels.${name}`, params)
  return {
    getStatus: () => call('getStatus'),
    saveKey: (id, key) => call('saveKey', { id, key }),
    clearKey: (id) => call('clearKey', { id }),
    test: (id) => call('test', { id }),
    resetStats: (id) => call('resetStats', { id }),
    refreshBalance: (id) => call('refreshBalance', { id }),
    probeEndpoints: (urls) => call('probeEndpoints', { urls }),
    listModels: (query) => call('listModels', query)
  }
}
export const AgentChannelsApiContext = createContext<AgentChannelsApi | null>(null)
export function useAgentChannelsApi(): AgentChannelsApi {
  const api = useContext(AgentChannelsApiContext)
  return api ?? window.api.agentChannels
}
