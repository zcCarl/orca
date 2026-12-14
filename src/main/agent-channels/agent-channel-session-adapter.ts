import { activeAgentChannel } from '../../shared/agent-channels/agent-channel-launch'
import {
  PREFERRED_CHANNEL,
  PREFERRED_CHANNEL_NAME,
  agentChannelModelId,
  nativeAgentChannelModel,
  parseAgentChannelModelId
} from '../../shared/agent-channels/agent-channel-model-selection'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionOptionsResult } from '../../shared/agent-session/options/protocol/agent-session-options-result'
import type { AgentModelCatalogLiveListing } from '../native-chat/agent-model-catalog/agent-model-catalog-entry'
import type {
  StructuredAgentRuntimeAdapter,
  StructuredAgentAdapterContext
} from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import { AgentSessionOptionRejectedError } from '../native-chat/agent-session-wire/options/structured-agent-session-option-error'

type Route = { id: string | null; name: string; qualified: boolean }
type Current = AgentSessionOptionsResult['current']

function nativeOptions<T extends { model?: string }>(options: T): T {
  return options.model ? { ...options, model: nativeAgentChannelModel(options.model) } : options
}

/** Providers see native IDs; durable intent and observations keep the acquisition's route. */
export function createAgentChannelSessionAdapter(
  agent: string,
  context: StructuredAgentAdapterContext,
  create: (context: StructuredAgentAdapterContext) => StructuredAgentRuntimeAdapter
): StructuredAgentRuntimeAdapter {
  if (agent !== 'codex' && agent !== 'claude') {
    return create(context)
  }
  const routes = new Map<string, Route>()
  const settings = () => context.deps.resolveAgentCommandSettings?.() ?? {}
  const resolveRoute = (model: string | undefined): Route => {
    const selected = parseAgentChannelModelId(model)
    const channel = selected
      ? settings().agentChannels?.find((row) => row.id === selected.channelId)
      : activeAgentChannel(agent, settings())
    const id = selected ? selected.channelId : channel ? PREFERRED_CHANNEL : null
    return {
      id,
      name: id === PREFERRED_CHANNEL ? PREFERRED_CHANNEL_NAME : (channel?.name ?? 'Official'),
      qualified: selected !== null || Boolean(settings().agentChannels?.length)
    }
  }
  const routeFor = (id: string) =>
    routes.get(id) ?? resolveRoute(context.store.getRecord(id)?.options?.model)
  const encode = (route: Route, model: string) =>
    !route.qualified || parseAgentChannelModelId(model)
      ? model
      : agentChannelModelId(route.id, model)
  const models = (route: Route, rows: readonly AgentSessionModelOption[]) =>
    rows.map((row) => ({
      ...row,
      id: encode(route, row.id),
      ...(route.qualified ? { channel: row.channel ?? { id: route.id, name: route.name } } : {}),
      ...(row.resolvedModel ? { resolvedModel: encode(route, row.resolvedModel) } : {})
    }))
  const current = (route: Route, value: Current): Current => ({
    ...value,
    ...(value.model ? { model: encode(route, value.model) } : {}),
    ...(value.reportedModel ? { reportedModel: encode(route, value.reportedModel) } : {}),
    ...(value.fallbackModel ? { fallbackModel: encode(route, value.fallbackModel) } : {})
  })
  const listing = (
    route: Route,
    value: AgentModelCatalogLiveListing
  ): AgentModelCatalogLiveListing => ({
    ...value,
    models: models(route, value.models),
    ...(value.launchOnlyModelId
      ? { launchOnlyModelId: encode(route, value.launchOnlyModelId) }
      : {}),
    ...(value.configuredDefault
      ? {
          configuredDefault: {
            ...value.configuredDefault,
            modelId: encode(route, value.configuredDefault.modelId),
            sameModelIds: value.configuredDefault.sameModelIds?.map((id) => encode(route, id))
          }
        }
      : {})
  })
  const report = <
    T extends { reportedOptions: Current; catalogListing?: AgentModelCatalogLiveListing }
  >(
    route: Route,
    value: T
  ): T => ({
    ...value,
    reportedOptions: current(route, value.reportedOptions),
    ...(value.catalogListing ? { catalogListing: listing(route, value.catalogListing) } : {})
  })
  const adapter = create({
    ...context,
    nativeChannelCatalog: (sessionId, entry) => {
      if (!entry) {
        return entry
      }
      const route = routeFor(sessionId)
      const nativeModels = entry.models
        .filter((row) => !row.channel || row.channel.id === route.id)
        .map((row) => ({
          ...row,
          id: nativeAgentChannelModel(row.id),
          ...(row.resolvedModel
            ? { resolvedModel: nativeAgentChannelModel(row.resolvedModel) }
            : {})
        }))
      return { ...entry, models: nativeModels }
    },
    deliverLifecycle: (event) =>
      context.deliverLifecycle(
        event.type === 'options-reported' ? report(routeFor(event.sessionId), event) : event
      )
  })
  const routeChanged = (id: string, model?: string) => {
    const current = routeFor(id)
    const next = resolveRoute(model)
    return current.id !== next.id || (agent === 'codex' && current.qualified !== next.qualified)
  }
  const mismatch = (id: string, model?: string) => model !== undefined && routeChanged(id, model)
  const launchModel = (id: string, options?: { model?: string }) =>
    options === undefined ? context.store.getRecord(id)?.options?.model : options.model
  const requireRoute = (id: string, model?: string, checkDefault = false) => {
    if ((model !== undefined || checkDefault) && routeChanged(id, model)) {
      throw new AgentSessionOptionRejectedError(
        'The selected channel needs a new connection. Send again after the current turn finishes.',
        'providerStarting'
      )
    }
  }
  const overrides: Partial<StructuredAgentRuntimeAdapter> = {
    acquire: async (input) => {
      const selectedModel = launchModel(input.identity.sessionId, input.options)
      const route = resolveRoute(selectedModel)
      routes.set(input.identity.sessionId, route)
      if (!route.qualified) {
        return adapter.acquire(input)
      }
      // Persist the routing intent, never the temporary upstream selected by the relay.
      const channelModel = agentChannelModelId(
        route.id,
        selectedModel ? nativeAgentChannelModel(selectedModel) : 'default'
      )
      return adapter.acquire({
        ...input,
        channelSelection: { model: channelModel, useDefault: !selectedModel },
        ...(input.options ? { options: nativeOptions(input.options) } : {})
      })
    },
    open: async (input) => report(routeFor(input.sessionId), await adapter.open(input)),
    requiresModelTransitionRestart: (input) =>
      (agent === 'codex'
        ? routeChanged(input.sessionId, launchModel(input.sessionId, input.executionOptions))
        : mismatch(input.sessionId, input.executionOptions?.model)) ||
      (adapter.requiresModelTransitionRestart?.({
        ...input,
        ...(input.executionOptions
          ? { executionOptions: nativeOptions(input.executionOptions) }
          : {})
      }) ??
        false),
    canSetOptionWhileIdle: (input) =>
      !(input.key === 'model' && mismatch(input.sessionId, input.value)) &&
      (adapter.canSetOptionWhileIdle?.({
        ...input,
        value: input.key === 'model' ? nativeAgentChannelModel(input.value) : input.value
      }) ??
        false),
    setOption: async (input) => {
      if (input.key === 'model') {
        requireRoute(input.sessionId, input.value)
      }
      const result = await adapter.setOption({
        ...input,
        value: input.key === 'model' ? nativeAgentChannelModel(input.value) : input.value
      })
      return result?.model
        ? { ...result, model: encode(routeFor(input.sessionId), result.model) }
        : result
    },
    dispatch: async (input) => {
      const userTurn =
        agent === 'codex' && input.body.from?.orchestration?.message !== 'mail-notice'
      requireRoute(
        input.sessionId,
        userTurn
          ? launchModel(input.sessionId, input.executionOptions)
          : input.executionOptions?.model,
        userTurn
      )
      const route = routeFor(input.sessionId)
      const result = await adapter.dispatch({
        ...input,
        ...(input.executionOptions
          ? { executionOptions: nativeOptions(input.executionOptions) }
          : {})
      })
      return 'ranOptions' in result && result.ranOptions?.model
        ? {
            ...result,
            ranOptions: { ...result.ranOptions, model: encode(route, result.ranOptions.model) }
          }
        : result
    },
    closeAll: async () => {
      await adapter.closeAll()
      routes.clear()
    }
  }
  if (adapter.projectOptions) {
    overrides.projectOptions = (id, options) => {
      const value = adapter.projectOptions!(id, nativeOptions(options))
      if (!value) {
        return value
      }
      const route = resolveRoute(options.model)
      return {
        models: models(route, value.models),
        options: value.options.model
          ? { ...value.options, model: encode(route, value.options.model) }
          : value.options
      }
    }
  }
  if (adapter.captureMessageSteeringInputs) {
    overrides.captureMessageSteeringInputs = (input) => {
      const value = adapter.captureMessageSteeringInputs!(input)
      if (value.kind !== 'codex') {
        return value
      }
      const route = routeFor(input.sessionId)
      const encodeOptions = <T extends { model?: string }>(options: T): T =>
        options.model ? { ...options, model: encode(route, options.model) } : options
      return {
        ...value,
        compiler: {
          ...value.compiler,
          active: encodeOptions(value.compiler.active),
          activeInput: encodeOptions(value.compiler.activeInput),
          defaults: encodeOptions(value.compiler.defaults),
          models: value.compiler.models.map((row) => ({ ...row, id: encode(route, row.id) }))
        }
      }
    }
  }
  if (adapter.readOptions) {
    overrides.readOptions = async (input) => {
      const value = await adapter.readOptions!(input)
      const route = routeFor(input.sessionId)
      return {
        ...value,
        models: models(route, value.models),
        current: current(route, value.current),
        ...(value.listedModelIds
          ? { listedModelIds: value.listedModelIds.map((id) => encode(route, id)) }
          : {}),
        ...(value.catalogListing ? { catalogListing: listing(route, value.catalogListing) } : {}),
        ...(value.projectCurrent
          ? {
              projectCurrent: (saved: Readonly<Record<string, string>>) =>
                mismatch(input.sessionId, saved.model)
                  ? { model: saved.model, confirmed: [] }
                  : current(route, value.projectCurrent!(nativeOptions(saved)))
            }
          : {})
      }
    }
  }
  if (adapter.compact) {
    overrides.compact = (input) => {
      requireRoute(input.sessionId, input.executionOptions?.model)
      return adapter.compact!({
        ...input,
        ...(input.executionOptions
          ? { executionOptions: nativeOptions(input.executionOptions) }
          : {})
      })
    }
  }
  if (adapter.changeThreadGoal) {
    overrides.changeThreadGoal = (input) => {
      requireRoute(input.sessionId, input.executionOptions?.model)
      return adapter.changeThreadGoal!({
        ...input,
        ...(input.executionOptions
          ? { executionOptions: nativeOptions(input.executionOptions) }
          : {})
      })
    }
  }
  return new Proxy(adapter, {
    get(target, key) {
      const replacement = Reflect.get(overrides, key)
      if (replacement !== undefined) {
        return replacement
      }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}
