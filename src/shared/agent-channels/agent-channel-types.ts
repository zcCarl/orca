import {
  PREFERRED_CHANNEL,
  agentChannelSelectionSettings,
  parseAgentChannelModelId
} from './agent-channel-model-selection'

export type AgentChannelProtocol = 'anthropic' | 'openai' | 'gemini'
export type AgentChannelAuthStyle = 'x-api-key' | 'bearer' | 'both'
export type AgentChannelRelayMode = 'failover' | 'manual'

export const AGENT_CHANNEL_PROTOCOLS: readonly AgentChannelProtocol[] = [
  'anthropic',
  'openai',
  'gemini'
]

/** A saved upstream; its API key lives in the encrypted channel key file, never in settings. */
export type AgentChannel = {
  provider?: { id: string; baseUrl: string; revision: string; override?: string; ownUrl?: boolean }
  id: string
  name: string
  protocol: AgentChannelProtocol
  baseUrl: string
  enabled: boolean
  authStyle?: AgentChannelAuthStyle
  /** Requested model -> model sent upstream; `*` matches any model. */
  modelMap?: Record<string, string>
  /** When set, health checks send a 1-token request with this model instead of listing models. */
  testModel?: string
  notes?: string
  websiteUrl?: string
  apiKeyUrl?: string
  /** Preset logo key, and the brand color its letter badge falls back to. */
  icon?: string
  iconColor?: string
  /** Upstream model per Claude role; OpenAI channels use only `main`. */
  models?: AgentChannelModels
}

export type AgentChannelModels = {
  main?: string
  haiku?: string
  sonnet?: string
  opus?: string
}

export type AgentChannelRelaySettings = {
  enabled: boolean
  port: number
  /** Local secret agents present to the relay; not an upstream key. */
  token: string
  mode: AgentChannelRelayMode
  /** Manual mode uses only this channel; failover mode tries it first. */
  pinned: Partial<Record<AgentChannelProtocol, string>>
  cooldownSeconds: number
  /** Agents that use their official account instead of the relay; switched from the status bar. */
  official?: AgentChannelProtocol[]
}

export const DEFAULT_AGENT_CHANNEL_RELAY_PORT = 15721
export const DEFAULT_AGENT_CHANNEL_COOLDOWN_SECONDS = 60

/** Agents the relay can front, and the protocol each speaks. */
const AGENT_CHANNEL_AGENT_PROTOCOL: Readonly<Record<string, AgentChannelProtocol>> = {
  claude: 'anthropic',
  codex: 'openai',
  antigravity: 'gemini'
}

export type AgentChannelSettings = {
  /** Custom API channels the local relay forwards agent traffic to. */
  agentChannels?: AgentChannel[]
  agentChannelRelay?: AgentChannelRelaySettings
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isAgentChannelProtocol(value: unknown): value is AgentChannelProtocol {
  return value === 'anthropic' || value === 'openai' || value === 'gemini'
}

export function defaultAgentChannelAuthStyle(
  protocol: AgentChannelProtocol
): AgentChannelAuthStyle {
  return protocol === 'anthropic' ? 'both' : 'bearer'
}

export function isAgentChannelAuthStyle(value: unknown): value is AgentChannelAuthStyle {
  return value === 'x-api-key' || value === 'bearer' || value === 'both'
}

export function normalizeAgentChannelBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim().replace(/\/+$/, '')
  try {
    const url = new URL(trimmed)
    return url.protocol === 'http:' || url.protocol === 'https:' ? trimmed : null
  } catch {
    return null
  }
}

function normalizeModelMap(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const entries = Object.entries(value).flatMap(([from, to]) => {
    const key = from.trim()
    return key && typeof to === 'string' && to.trim() ? [[key, to.trim()] as const] : []
  })
  return entries.length ? Object.fromEntries(entries) : undefined
}

function normalizeChannel(item: Record<string, unknown>): AgentChannel | null {
  const id = typeof item.id === 'string' ? item.id.trim() : ''
  const baseUrl = normalizeAgentChannelBaseUrl(item.baseUrl)
  if (!id || id === PREFERRED_CHANNEL || !isAgentChannelProtocol(item.protocol) || !baseUrl) {
    return null
  }
  const modelMap = normalizeModelMap(item.modelMap)
  const models = normalizeModelMap(item.models)
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const testModel = text(item.testModel)
  const notes = text(item.notes)
  const websiteUrl = normalizeAgentChannelBaseUrl(item.websiteUrl)
  const apiKeyUrl = normalizeAgentChannelBaseUrl(item.apiKeyUrl)
  const icon = /^[a-z0-9_-]{1,40}$/.test(text(item.icon)) ? text(item.icon) : ''
  const iconColor = /^#[0-9a-f]{6}$/i.test(text(item.iconColor)) ? text(item.iconColor) : ''
  return {
    id,
    ...(isRecord(item.provider) &&
    text(item.provider.id) &&
    text(item.provider.revision) &&
    normalizeAgentChannelBaseUrl(item.provider.baseUrl)
      ? {
          provider: {
            id: text(item.provider.id),
            baseUrl: text(item.provider.baseUrl),
            revision: text(item.provider.revision),
            ...(text(item.provider.override) ? { override: text(item.provider.override) } : {}),
            ...(item.provider.ownUrl === true ? { ownUrl: true } : {})
          }
        }
      : {}),
    name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : baseUrl,
    protocol: item.protocol,
    baseUrl,
    enabled: item.enabled !== false,
    ...(isAgentChannelAuthStyle(item.authStyle) ? { authStyle: item.authStyle } : {}),
    ...(modelMap ? { modelMap } : {}),
    ...(testModel ? { testModel } : {}),
    ...(notes ? { notes } : {}),
    ...(websiteUrl ? { websiteUrl } : {}),
    ...(apiKeyUrl ? { apiKeyUrl } : {}),
    ...(icon ? { icon } : {}),
    ...(iconColor ? { iconColor } : {}),
    ...(models ? { models: pickModelRoles(models) } : {})
  }
}

export function normalizeAgentChannels(value: unknown): AgentChannel[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const channels: AgentChannel[] = []
  for (const raw of value) {
    const channel = isRecord(raw) ? normalizeChannel(raw) : null
    if (channel && !seen.has(channel.id)) {
      seen.add(channel.id)
      channels.push(channel)
    }
  }
  return channels
}

export function normalizeAgentChannelRelay(
  value: unknown,
  createToken: () => string
): AgentChannelRelaySettings {
  const item = isRecord(value) ? value : {}
  const port =
    typeof item.port === 'number' &&
    Number.isInteger(item.port) &&
    item.port > 0 &&
    item.port < 65536
      ? item.port
      : DEFAULT_AGENT_CHANNEL_RELAY_PORT
  const cooldown =
    typeof item.cooldownSeconds === 'number' && item.cooldownSeconds >= 0
      ? Math.min(Math.round(item.cooldownSeconds), 86_400)
      : DEFAULT_AGENT_CHANNEL_COOLDOWN_SECONDS
  const pinnedRaw = isRecord(item.pinned) ? item.pinned : {}
  const pinned: Partial<Record<AgentChannelProtocol, string>> = {}
  for (const protocol of AGENT_CHANNEL_PROTOCOLS) {
    const id = pinnedRaw[protocol]
    if (typeof id === 'string' && id) {
      pinned[protocol] = id
    }
  }
  const officialRaw: unknown[] = Array.isArray(item.official) ? item.official : []
  const official = AGENT_CHANNEL_PROTOCOLS.filter((protocol) => officialRaw.includes(protocol))
  return {
    enabled: item.enabled === true,
    port,
    token: typeof item.token === 'string' && item.token.length >= 16 ? item.token : createToken(),
    mode: item.mode === 'manual' ? 'manual' : 'failover',
    pinned,
    cooldownSeconds: cooldown,
    ...(official.length ? { official } : {})
  }
}

export function agentChannelRelayOrigin(relay: Pick<AgentChannelRelaySettings, 'port'>): string {
  return `http://127.0.0.1:${relay.port}`
}

/** Env that points a local agent at Orca's relay; empty when the relay cannot serve it. */
export function agentChannelRelayEnv(
  agent: string,
  settings: AgentChannelSettings | null | undefined,
  isRemote: boolean,
  selectedModel?: string
): Record<string, string> {
  settings = agentChannelSelectionSettings(agent, settings ?? {}, selectedModel)
  const relay = settings?.agentChannelRelay
  const protocol = Object.hasOwn(AGENT_CHANNEL_AGENT_PROTOCOL, agent)
    ? AGENT_CHANNEL_AGENT_PROTOCOL[agent]
    : undefined
  // A remote agent cannot reach this host's loopback relay.
  if (
    isRemote ||
    !relay?.enabled ||
    !relay.token ||
    !protocol ||
    relay.official?.includes(protocol)
  ) {
    return {}
  }
  const hasChannel = (settings?.agentChannels ?? []).some(
    (channel) => channel.enabled && channel.protocol === protocol
  )
  if (!hasChannel) {
    return {}
  }
  const channel = orderAgentChannelCandidates(settings?.agentChannels ?? [], relay, protocol)[0]
  const selected = parseAgentChannelModelId(selectedModel)
  const origin = agentChannelRelayOrigin(relay)
  const route =
    selected?.channelId && selected.channelId !== PREFERRED_CHANNEL
      ? `/channel/${encodeURIComponent(selected.channelId)}`
      : ''
  if (protocol === 'gemini') {
    return { GOOGLE_GEMINI_BASE_URL: `${origin}/gemini${route}`, GEMINI_API_KEY: relay.token }
  }
  return protocol === 'anthropic'
    ? {
        ANTHROPIC_BASE_URL: `${origin}/anthropic${route}`,
        ANTHROPIC_AUTH_TOKEN: relay.token,
        ANTHROPIC_API_KEY: relay.token,
        CLAUDE_CODE_OAUTH_TOKEN: '',
        ...(channel?.models?.main ? { ANTHROPIC_MODEL: channel.models.main } : {}),
        ...(channel?.models?.haiku ? { ANTHROPIC_DEFAULT_HAIKU_MODEL: channel.models.haiku } : {}),
        ...(channel?.models?.sonnet
          ? { ANTHROPIC_DEFAULT_SONNET_MODEL: channel.models.sonnet }
          : {}),
        ...(channel?.models?.opus ? { ANTHROPIC_DEFAULT_OPUS_MODEL: channel.models.opus } : {})
      }
    : { OPENAI_BASE_URL: `${origin}/openai${route}/v1`, OPENAI_API_KEY: relay.token }
}

/** Order the relay tries channels in: pinned first, then saved order; manual uses only the pin. */
export function orderAgentChannelCandidates(
  channels: readonly AgentChannel[],
  relay: Pick<AgentChannelRelaySettings, 'mode' | 'pinned'>,
  protocol: AgentChannelProtocol
): AgentChannel[] {
  const usable = channels.filter((channel) => channel.enabled && channel.protocol === protocol)
  const pinnedId = relay.pinned[protocol]
  const pinned = usable.find((channel) => channel.id === pinnedId)
  if (relay.mode === 'manual') {
    return pinned ? [pinned] : usable.slice(0, 1)
  }
  return pinned ? [pinned, ...usable.filter((channel) => channel !== pinned)] : usable
}

/** Upstream URL for a relay path; tolerates base URLs that already end in /v1. */
export function agentChannelUpstreamUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  if (path.startsWith('/v1beta/')) {
    return base.replace(/\/v1(?:beta)?$/i, '') + path
  }
  const rest = path.startsWith('/') ? path : `/${path}`
  if (/\/v1$/i.test(base) && /^\/v1(\/|$|\?)/i.test(rest)) {
    return `${base}${rest.slice(3)}`
  }
  return `${base}${rest}`
}

function pickModelRoles(models: Record<string, string>): AgentChannelModels {
  return Object.fromEntries(
    (['main', 'haiku', 'sonnet', 'opus'] as const).flatMap((role) =>
      models[role] ? [[role, models[role]]] : []
    )
  )
}

/** Explicit mapping wins; otherwise Claude's model family picks the channel's role model. */
export function mapAgentChannelModel(
  model: string,
  channel: Pick<AgentChannel, 'modelMap' | 'models'>
): string {
  const mapped =
    channel.modelMap && Object.hasOwn(channel.modelMap, model)
      ? channel.modelMap[model]
      : channel.modelMap?.['*']
  if (mapped) {
    return mapped
  }
  const roles = channel.models
  if (!roles || Object.values(roles).includes(model)) {
    return model
  }
  const family = /haiku/i.test(model)
    ? roles.haiku
    : /opus/i.test(model)
      ? roles.opus
      : /sonnet/i.test(model)
        ? roles.sonnet
        : undefined
  return family ?? (/^claude[-.]/i.test(model) ? roles.main : undefined) ?? model
}
