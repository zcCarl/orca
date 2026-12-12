import {
  agentChannelRelayEnv,
  orderAgentChannelCandidates,
  type AgentChannelSettings
} from './agent-channel-types'
import {
  agentChannelSelectionSettings,
  parseAgentChannelModelId
} from './agent-channel-model-selection'

export function activeAgentChannel(agent: string, settings: AgentChannelSettings) {
  if (Object.keys(agentChannelRelayEnv(agent, settings, false)).length === 0) {
    return null
  }
  const protocol = agent === 'claude' ? 'anthropic' : 'openai'
  return (
    orderAgentChannelCandidates(
      settings.agentChannels ?? [],
      settings.agentChannelRelay!,
      protocol
    )[0] ?? null
  )
}

/** A separate provider prevents a saved ChatGPT login from overriding channel authentication. */
export function agentChannelLaunchArgs(
  agent: string,
  settings: AgentChannelSettings,
  selectedModel?: string
): string[] {
  if (agent === 'codex' && parseAgentChannelModelId(selectedModel)?.channelId === null) {
    return ['-c', 'model_provider="openai"']
  }
  settings = agentChannelSelectionSettings(agent, settings, selectedModel)
  const channel = activeAgentChannel(agent, settings)
  if (!channel) {
    return []
  }
  const env = agentChannelRelayEnv(agent, settings, false, selectedModel)
  if (agent !== 'codex') {
    return []
  }
  const values = {
    model_provider: 'orca_channel',
    'model_providers.orca_channel.name': 'Orca channel',
    'model_providers.orca_channel.base_url': env.OPENAI_BASE_URL,
    'model_providers.orca_channel.env_key': 'OPENAI_API_KEY',
    'model_providers.orca_channel.wire_api': 'responses',
    'model_providers.orca_channel.requires_openai_auth': false,
    ...(channel.models?.main ? { model: channel.models.main } : {})
  }
  return Object.entries(values).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`])
}
