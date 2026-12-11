// Preset endpoints and default models adapted from cc-switch (MIT, https://github.com/farion1231/cc-switch); referral links removed.
import presetData from './agent-channel-presets.json'
import {
  isAgentChannelAuthStyle,
  isAgentChannelProtocol,
  isRecord,
  type AgentChannel,
  type AgentChannelAuthStyle,
  type AgentChannelModels,
  type AgentChannelProtocol
} from './agent-channel-types'

export type AgentChannelPresetCategory =
  | 'cn_official'
  | 'aggregator'
  | 'third_party'
  | 'cloud'
  | 'local'

export const AGENT_CHANNEL_PRESET_CATEGORIES: readonly AgentChannelPresetCategory[] = [
  'cn_official',
  'aggregator',
  'third_party',
  'cloud',
  'local'
]

export type AgentChannelPreset = {
  name: string
  protocol: AgentChannelProtocol
  category: AgentChannelPresetCategory
  baseUrl: string
  authStyle: AgentChannelAuthStyle
  websiteUrl?: string
  apiKeyUrl?: string
  /** Alternative request addresses offered by the speed test. */
  endpoints?: string[]
  models?: AgentChannelModels
  icon?: string
  iconColor?: string
}

function isCategory(value: unknown): value is AgentChannelPresetCategory {
  return AGENT_CHANNEL_PRESET_CATEGORIES.some((category) => category === value)
}

function readPreset(raw: unknown): AgentChannelPreset | null {
  if (
    !isRecord(raw) ||
    typeof raw.name !== 'string' ||
    typeof raw.baseUrl !== 'string' ||
    !isAgentChannelProtocol(raw.protocol) ||
    !isCategory(raw.category) ||
    !isAgentChannelAuthStyle(raw.authStyle)
  ) {
    return null
  }
  const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value ? value : undefined
  const models = isRecord(raw.models) ? raw.models : {}
  return {
    name: raw.name,
    protocol: raw.protocol,
    category: raw.category,
    baseUrl: raw.baseUrl,
    authStyle: raw.authStyle,
    websiteUrl: text(raw.websiteUrl),
    apiKeyUrl: text(raw.apiKeyUrl),
    icon: text(raw.icon),
    iconColor: text(raw.iconColor),
    endpoints: Array.isArray(raw.endpoints)
      ? raw.endpoints.filter((url): url is string => typeof url === 'string')
      : undefined,
    models: {
      main: text(models.main),
      haiku: text(models.haiku),
      sonnet: text(models.sonnet),
      opus: text(models.opus)
    }
  }
}

const PRESETS: readonly AgentChannelPreset[] = presetData.flatMap((raw: unknown) => {
  const preset = readPreset(raw)
  return preset ? [preset] : []
})

export function agentChannelPresets(protocol: AgentChannelProtocol): AgentChannelPreset[] {
  return PRESETS.filter((preset) => preset.protocol === protocol)
}

/** The fields a preset fills; the id, enabled state and anything typed elsewhere are kept. */
export function applyAgentChannelPreset(
  channel: AgentChannel,
  preset: AgentChannelPreset
): AgentChannel {
  return {
    ...channel,
    name: preset.name,
    baseUrl: preset.baseUrl,
    authStyle: preset.authStyle,
    websiteUrl: preset.websiteUrl,
    apiKeyUrl: preset.apiKeyUrl,
    icon: preset.icon,
    iconColor: preset.iconColor,
    models: { ...preset.models }
  }
}
