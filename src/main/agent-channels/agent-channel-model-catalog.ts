import { channelKeyId } from '../../shared/agent-channels/channel-provider'
import { createHash } from 'node:crypto'
import { activeAgentChannel } from '../../shared/agent-channels/agent-channel-launch'
import {
  PREFERRED_CHANNEL,
  PREFERRED_CHANNEL_NAME,
  agentChannelModelId,
  nativeAgentChannelModel
} from '../../shared/agent-channels/agent-channel-model-selection'
import type {
  AgentChannel,
  AgentChannelSettings
} from '../../shared/agent-channels/agent-channel-types'
import type {
  AgentModelCatalogProbe,
  AgentModelCatalogResolvedProbe
} from '../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from '../native-chat/agent-model-catalog/agent-model-catalog-entry'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { readAgentChannelModelRows } from './agent-channel-health'
import { channelModelEfforts } from './agent-channel-model-efforts'
import { fetchAgentChannel } from './agent-channel-service'
import { readAgentChannelKey } from './agent-channel-key-store'

async function channelListing(channel: AgentChannel, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const declared = [
    ...Object.values(channel.models ?? {}),
    ...Object.values(channel.modelMap ?? {}),
    ...Object.keys(channel.modelMap ?? {}).filter((id) => id !== '*')
  ]
  const key = await readAgentChannelKey(channelKeyId(channel))
  let listed = new Map<string, Record<string, unknown>>()
  try {
    if (!key) {
      throw new Error('Save an API key for this channel.')
    }
    listed = await readAgentChannelModelRows(channel, key, fetchAgentChannel, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (!declared.length && channel.protocol !== 'gemini') {
      throw error
    }
  }
  const ids = [...new Set([...declared, ...listed.keys()].filter(Boolean))]
  return { ids, channel, listed }
}

function channelModels(
  { ids, channel, listed }: Awaited<ReturnType<typeof channelListing>>,
  official: readonly AgentSessionModelOption[]
): AgentSessionModelOption[] {
  if (channel.protocol === 'gemini' && official.length) {
    return official.map((row) => ({
      ...row,
      id: agentChannelModelId(channel.id, row.id),
      ...(row.resolvedModel
        ? { resolvedModel: agentChannelModelId(channel.id, row.resolvedModel) }
        : {}),
      channel: { id: channel.id, name: channel.name },
      isDefault: false
    }))
  }
  return ids.map((id) => ({
    id: agentChannelModelId(channel.id, id),
    label: id,
    channel: { id: channel.id, name: channel.name },
    isDefault: false,
    ...channelModelEfforts(channel, id, listed, official)
  }))
}

export function withAgentChannelCatalog(
  agent: string,
  original: AgentModelCatalogProbe,
  settings: () => AgentChannelSettings
): AgentModelCatalogProbe {
  if (agent !== 'codex' && agent !== 'claude' && agent !== 'antigravity') {
    return original
  }
  const channels = () =>
    (settings().agentChannels ?? []).filter(
      (channel) =>
        channel.enabled &&
        channel.protocol ===
          (agent === 'claude' ? 'anthropic' : agent === 'antigravity' ? 'gemini' : 'openai')
    )
  const aggregate = async (
    official: () => Promise<AgentModelCatalogSuccess>,
    signal?: AbortSignal
  ): Promise<AgentModelCatalogSuccess> => {
    const saved = channels()
    if (!saved.length) {
      return official()
    }
    const [[first], results] = await Promise.all([
      Promise.allSettled([official()]),
      Promise.allSettled(saved.map((channel) => channelListing(channel, signal)))
    ])
    signal?.throwIfAborted()
    const base = first.status === 'fulfilled' ? first.value : undefined
    const models: AgentSessionModelOption[] = (base?.models ?? []).map((model) => ({
      ...model,
      id: agentChannelModelId(null, model.id),
      ...(model.resolvedModel
        ? { resolvedModel: agentChannelModelId(null, model.resolvedModel) }
        : {}),
      channel: { id: null, name: 'Official' }
    }))
    for (const result of results) {
      if (result.status === 'fulfilled') {
        models.push(...channelModels(result.value, base?.models ?? []))
      }
    }
    if (!models.length && first.status === 'rejected') {
      throw first.reason
    }
    const active = activeAgentChannel(agent, settings())
    const relay = settings().agentChannelRelay
    if (relay?.enabled) {
      const routed = new Map<string, AgentSessionModelOption>()
      // Prefer the active channel's capabilities when two catalogs advertise the same model.
      for (const row of models) {
        if (!row.channel?.id) {
          continue
        }
        const native = nativeAgentChannelModel(row.id)
        if (routed.has(native) && row.channel.id !== active?.id) {
          continue
        }
        routed.set(native, {
          ...row,
          id: agentChannelModelId(PREFERRED_CHANNEL, native),
          channel: { id: PREFERRED_CHANNEL, name: PREFERRED_CHANNEL_NAME }
        })
      }
      models.unshift(...routed.values())
    }
    const preferredNative =
      agent === 'antigravity' && active
        ? (base?.configured?.model ?? base?.models.find((row) => row.isDefault)?.id)
        : undefined
    const defaultModel = preferredNative
      ? agentChannelModelId(PREFERRED_CHANNEL, preferredNative)
      : active?.models?.main
        ? agentChannelModelId(PREFERRED_CHANNEL, active.models.main)
        : base?.configured?.model
          ? agentChannelModelId(null, base.configured.model)
          : undefined
    return {
      ...base,
      models: models.map((model) => ({
        ...model,
        isDefault: defaultModel ? model.id === defaultModel : model.isDefault
      })),
      origin: 'probe',
      complete: base?.complete !== false,
      accountKnown:
        models.some((model) => model.channel?.id !== null) || (base?.accountKnown ?? true),
      ...(base?.unavailable?.reason === 'notSignedIn' &&
      models.some((model) => model.channel?.id !== null)
        ? { unavailable: undefined }
        : {}),
      ...(defaultModel
        ? { configured: { ...(active?.models?.main ? {} : base?.configured), model: defaultModel } }
        : {})
    }
  }
  const resolve = async (
    official: () => Promise<AgentModelCatalogResolvedProbe>
  ): Promise<AgentModelCatalogResolvedProbe> => {
    if (!channels().length) {
      return official()
    }
    const resolved = await official().then(
      (value) => ({ value }),
      (error: unknown) => ({ error })
    )
    const snapshot = settings()
    const keys = await Promise.all(
      channels().map((channel) => readAgentChannelKey(channelKeyId(channel)))
    )
    const identity = {
      official: 'value' in resolved ? resolved.value.identity : null,
      channelModelVersion: 3,
      channels: snapshot.agentChannels,
      relay: snapshot.agentChannelRelay?.port
    }
    return {
      identity,
      inputStamp: createHash('sha256')
        .update(
          JSON.stringify({
            identity,
            relay: snapshot.agentChannelRelay,
            keys,
            stamp: 'value' in resolved ? resolved.value.inputStamp : null
          })
        )
        .digest('hex'),
      run: (signal, operation, selected) =>
        aggregate(async () => {
          if ('error' in resolved) {
            throw resolved.error
          }
          return resolved.value.run(signal, operation, selected?.map(nativeAgentChannelModel))
        }, signal)
    }
  }
  const probe: AgentModelCatalogProbe = (home, options) =>
    aggregate(
      () =>
        original(home, {
          ...options,
          publish: undefined,
          selectedModels: options?.selectedModels?.map(nativeAgentChannelModel)
        }),
      options?.signal
    )
  if (original.resolve) {
    probe.resolve = (...args) => resolve(() => original.resolve!(...args))
  }
  if (original.resolveLegacy) {
    probe.resolveLegacy = (...args) => resolve(() => original.resolveLegacy!(...args))
  }
  return probe
}
