import { createHash } from 'node:crypto'
import { activeAgentChannel } from '../../shared/agent-channels/agent-channel-launch'
import type {
  AgentChannel,
  AgentChannelSettings
} from '../../shared/agent-channels/agent-channel-types'
import type { AgentModelCatalogProbe } from '../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from '../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { listAgentChannelModels } from './agent-channel-health'
import { fetchAgentChannel } from './agent-channel-service'
import { readAgentChannelKey } from './agent-channel-key-store'

export function withAgentChannelCatalog(
  agent: string,
  original: AgentModelCatalogProbe,
  settings: () => AgentChannelSettings
): AgentModelCatalogProbe {
  const configured = () => activeAgentChannel(agent, settings())
  const resolveChannel = async (channel: AgentChannel) => {
    const identity = { channel, relay: settings().agentChannelRelay?.port }
    const key = await readAgentChannelKey(channel.id)
    return {
      identity,
      inputStamp: createHash('sha256')
        .update(JSON.stringify({ ...identity, key }))
        .digest('hex'),
      run: (signal?: AbortSignal) => listing(channel, signal)
    }
  }
  const listing = async (
    channel: AgentChannel,
    signal?: AbortSignal
  ): Promise<AgentModelCatalogSuccess> => {
    signal?.throwIfAborted()
    const key = await readAgentChannelKey(channel.id)
    if (!key) {
      throw new Error('Save an API key for the selected channel.')
    }
    const declared = [
      ...Object.values(channel.models ?? {}),
      ...Object.values(channel.modelMap ?? {}),
      ...Object.keys(channel.modelMap ?? {}).filter((id) => id !== '*')
    ]
    let listed: string[] = []
    try {
      listed = await listAgentChannelModels(channel, key, fetchAgentChannel, signal)
    } catch (error) {
      signal?.throwIfAborted()
      if (declared.length === 0) {
        throw error
      }
    }
    const ids = [...new Set([...declared, ...listed].filter(Boolean))]
    const defaultModel = channel.models?.main
    return {
      models: ids.map((id) => ({
        id,
        label: id,
        isDefault: id === defaultModel,
        efforts: [],
        effortsKnown: false
      })),
      configured: { model: defaultModel },
      origin: 'probe',
      // Saved model declarations are authoritative for channels without a listing endpoint.
      complete: true,
      accountKnown: true
    }
  }
  const probe: AgentModelCatalogProbe = (home, options) => {
    const channel = configured()
    return channel ? listing(channel, options?.signal) : original(home, options)
  }
  if (original.resolve) {
    probe.resolve = async (...args) => {
      const channel = configured()
      return channel ? resolveChannel(channel) : original.resolve!(...args)
    }
  }
  if (original.resolveLegacy) {
    probe.resolveLegacy = async (...args) => {
      const channel = configured()
      return channel ? resolveChannel(channel) : original.resolveLegacy!(...args)
    }
  }
  return probe
}
