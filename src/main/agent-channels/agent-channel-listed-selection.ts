import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeRegistration
} from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import { activeAgentChannel } from '../../shared/agent-channels/agent-channel-launch'
import {
  PREFERRED_CHANNEL,
  agentChannelModelId,
  parseAgentChannelModelId
} from '../../shared/agent-channels/agent-channel-model-selection'
import type { AgentChannelSettings } from '../../shared/agent-channels/agent-channel-types'
import type { StructuredAgentDefinition } from '../native-chat/agent-session-wire/providers/structured-agent-definition'

/** Older chats saved only the native ID. Use the same host default as acquisition, never the first matching name. */
export function withAgentChannelSelection(
  definition: StructuredAgentDefinition,
  settings?: () => AgentChannelSettings
): StructuredAgentDefinition {
  const { agent, restingOptions } = definition
  if (!settings || (agent !== 'codex' && agent !== 'claude' && agent !== 'antigravity')) {
    return definition
  }
  return {
    ...definition,
    restingOptions: {
      ...restingOptions,
      listedSelection(saved, listed) {
        const prior = restingOptions.listedSelection?.(saved, listed) ?? null
        const options = prior ?? saved
        if (!options.model || parseAgentChannelModelId(options.model)) {
          return prior
        }
        const channel = activeAgentChannel(agent, settings())
        const model = agentChannelModelId(channel ? PREFERRED_CHANNEL : null, options.model)
        return listed.some((row) => row.id === model) ? { ...options, model } : prior
      }
    }
  }
}

export function channelRegistration(context: StructuredAgentAdapterContext) {
  return ({ definition, createAdapter }: StructuredAgentRuntimeRegistration) => ({
    definition: withAgentChannelSelection(definition, context.deps.resolveAgentCommandSettings),
    adapter: createAdapter(context)
  })
}
