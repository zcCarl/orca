import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import {
  normalizeAgentChannels,
  normalizeAgentChannelRelay
} from '../../../../src/shared/agent-channels/agent-channel-types'

const settings = z
  .object({
    agentChannels: z.array(z.unknown()).optional(),
    agentChannelRelay: z.unknown().optional()
  })
  .transform((value) => ({
    agentChannels: normalizeAgentChannels(value.agentChannels),
    agentChannelRelay: normalizeAgentChannelRelay(value.agentChannelRelay, () => '')
  }))
const stats = z.looseObject({ requests: z.number(), successes: z.number(), failures: z.number() })
const status = z.object({
  running: z.boolean(),
  error: z.string().optional(),
  channels: z.record(
    z.string(),
    z.looseObject({
      hasKey: z.boolean(),
      stats,
      balance: z
        .object({
          ok: z.boolean(),
          remaining: z.number().optional(),
          currency: z.string().optional(),
          error: z.string().optional()
        })
        .optional(),
      health: z.looseObject({ ok: z.boolean(), error: z.string().optional() }).optional()
    })
  )
})
export const getChannels = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'channels.getChannels',
    method: 'settings.agentChannels.get',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('value', settings)
  })
)
export const updateChannels = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'channels.updateChannels',
    method: 'settings.agentChannels.update',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('value', settings)
  })
)
export const getChannelStatus = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'channels.getChannelStatus',
    method: 'settings.agentChannels.getStatus',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('value', status)
  })
)
export const saveChannelKey = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'channels.saveChannelKey',
    method: 'settings.agentChannels.saveKey',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('value', status)
  })
)
export const clearChannelKey = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'channels.clearChannelKey',
    method: 'settings.agentChannels.clearKey',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('value', status)
  })
)
export const testChannel = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'channels.testChannel',
    method: 'settings.agentChannels.test',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('value', status)
  })
)
export const resetChannelStats = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'channels.resetChannelStats',
    method: 'settings.agentChannels.resetStats',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('value', status)
  })
)
export const refreshChannelBalance = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'channels.refreshChannelBalance',
    method: 'settings.agentChannels.refreshBalance',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('value', status)
  })
)
export const listChannelModels = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'channels.listChannelModels',
    method: 'settings.agentChannels.listModels',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('value', z.array(z.string()))
  })
)

export const probeChannelEndpoints = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'channels.probeEndpoints',
    method: 'settings.agentChannels.probeEndpoints',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'value',
      z.array(
        z.object({
          url: z.string(),
          ok: z.boolean(),
          latencyMs: z.number().optional(),
          error: z.string().optional()
        })
      )
    )
  })
)
