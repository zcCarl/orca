import type { AgentChannelSettings } from './agent-channel-types'

const PREFIX = 'orca-channel:'

// Stable identity for an automatically routed model, independent of the serving channel.
export const PREFERRED_CHANNEL = '@orca-preferred'
export const PREFERRED_CHANNEL_NAME = 'Follow preferred channel'

export type AgentChannelModelSelection = { channelId: string | null; model: string }

export function agentChannelModelId(channelId: string | null, model: string): string {
  return `${PREFIX}${encodeURIComponent(channelId ?? '')}:${encodeURIComponent(model)}`
}

export function parseAgentChannelModelId(
  value: string | undefined
): AgentChannelModelSelection | null {
  if (!value?.startsWith(PREFIX)) {
    return null
  }
  const parts = value.slice(PREFIX.length).split(':')
  if (parts.length !== 2) {
    throw new Error('Invalid channel model selection')
  }
  try {
    const channelId = decodeURIComponent(parts[0]!) || null
    const model = decodeURIComponent(parts[1]!)
    if (!model) {
      throw new Error('Missing model')
    }
    return { channelId, model }
  } catch {
    throw new Error('Invalid channel model selection')
  }
}

export function nativeAgentChannelModel(value: string): string {
  return parseAgentChannelModelId(value)?.model ?? value
}

/** A qualified choice owns its route; unqualified choices retain the existing host default. */
export function agentChannelSelectionSettings<T extends AgentChannelSettings>(
  agent: string,
  settings: T,
  model?: string
): T {
  const selection = parseAgentChannelModelId(model)
  if (!selection || (agent !== 'codex' && agent !== 'claude' && agent !== 'antigravity')) {
    return settings
  }
  const protocol = agent === 'claude' ? 'anthropic' : agent === 'antigravity' ? 'gemini' : 'openai'
  if (selection.channelId === null) {
    return { ...settings, agentChannels: [] }
  }
  if (selection.channelId === PREFERRED_CHANNEL) {
    if (
      !settings.agentChannelRelay?.enabled ||
      !settings.agentChannelRelay.token ||
      !settings.agentChannels?.some((c) => c.enabled && c.protocol === protocol)
    ) {
      throw new Error('Enable a compatible custom channel before using the preferred route.')
    }
    return { ...settings, agentChannelRelay: { ...settings.agentChannelRelay, official: [] } }
  }
  const channel = settings.agentChannels?.find((row) => row.id === selection.channelId)
  if (!channel?.enabled || channel.protocol !== protocol) {
    throw new Error('The selected channel is unavailable. Choose another channel.')
  }
  if (!settings.agentChannelRelay?.enabled || !settings.agentChannelRelay.token) {
    throw new Error('Enable the custom channel relay before using this channel.')
  }
  return {
    ...settings,
    agentChannels: [channel],
    agentChannelRelay: {
      ...settings.agentChannelRelay,
      mode: 'manual',
      pinned: { [protocol]: channel.id },
      official: []
    }
  }
}
