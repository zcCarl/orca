export type AgentChannelProtocol = 'anthropic' | 'openai'
export type AgentChannelAuthStyle = 'x-api-key' | 'bearer' | 'both'
export type AgentChannelRelayMode = 'failover' | 'manual'

export const AGENT_CHANNEL_PROTOCOLS: readonly AgentChannelProtocol[] = ['anthropic', 'openai']

/** A saved upstream; its API key lives in the encrypted channel key file, never in settings. */
export type AgentChannel = {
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
}

export const DEFAULT_AGENT_CHANNEL_RELAY_PORT = 15721
export const DEFAULT_AGENT_CHANNEL_COOLDOWN_SECONDS = 60

/** Agents the relay can front, and the protocol each speaks. */
const AGENT_CHANNEL_AGENT_PROTOCOL: Readonly<Record<string, AgentChannelProtocol>> = {
  claude: 'anthropic',
  codex: 'openai'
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
  return value === 'anthropic' || value === 'openai'
}

export function defaultAgentChannelAuthStyle(
  protocol: AgentChannelProtocol
): AgentChannelAuthStyle {
  return protocol === 'anthropic' ? 'both' : 'bearer'
}

function isAuthStyle(value: unknown): value is AgentChannelAuthStyle {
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
  if (!id || !isAgentChannelProtocol(item.protocol) || !baseUrl) {
    return null
  }
  const modelMap = normalizeModelMap(item.modelMap)
  const testModel = typeof item.testModel === 'string' ? item.testModel.trim() : ''
  return {
    id,
    name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : baseUrl,
    protocol: item.protocol,
    baseUrl,
    enabled: item.enabled !== false,
    ...(isAuthStyle(item.authStyle) ? { authStyle: item.authStyle } : {}),
    ...(modelMap ? { modelMap } : {}),
    ...(testModel ? { testModel } : {})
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
  return {
    enabled: item.enabled === true,
    port,
    token: typeof item.token === 'string' && item.token.length >= 16 ? item.token : createToken(),
    mode: item.mode === 'manual' ? 'manual' : 'failover',
    pinned,
    cooldownSeconds: cooldown
  }
}

export function agentChannelRelayOrigin(relay: Pick<AgentChannelRelaySettings, 'port'>): string {
  return `http://127.0.0.1:${relay.port}`
}

/** Env that points a local agent at Orca's relay; empty when the relay cannot serve it. */
export function agentChannelRelayEnv(
  agent: string,
  settings: AgentChannelSettings | null | undefined,
  isRemote: boolean
): Record<string, string> {
  const relay = settings?.agentChannelRelay
  const protocol = Object.hasOwn(AGENT_CHANNEL_AGENT_PROTOCOL, agent)
    ? AGENT_CHANNEL_AGENT_PROTOCOL[agent]
    : undefined
  // A remote agent cannot reach this host's loopback relay.
  if (isRemote || !relay?.enabled || !relay.token || !protocol) {
    return {}
  }
  const hasChannel = (settings?.agentChannels ?? []).some(
    (channel) => channel.enabled && channel.protocol === protocol
  )
  if (!hasChannel) {
    return {}
  }
  const origin = agentChannelRelayOrigin(relay)
  return protocol === 'anthropic'
    ? { ANTHROPIC_BASE_URL: `${origin}/anthropic`, ANTHROPIC_AUTH_TOKEN: relay.token }
    : { OPENAI_BASE_URL: `${origin}/openai/v1`, OPENAI_API_KEY: relay.token }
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
  const rest = path.startsWith('/') ? path : `/${path}`
  if (/\/v1$/i.test(base) && /^\/v1(\/|$|\?)/i.test(rest)) {
    return `${base}${rest.slice(3)}`
  }
  return `${base}${rest}`
}

export function mapAgentChannelModel(
  model: string,
  modelMap: Readonly<Record<string, string>> | undefined
): string {
  if (!modelMap) {
    return model
  }
  return modelMap[model] ?? modelMap['*'] ?? model
}
