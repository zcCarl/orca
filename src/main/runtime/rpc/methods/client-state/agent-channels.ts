import {
  ChannelId,
  OptionalChannelId,
  ChannelUpdate,
  ChannelKey,
  ChannelEndpoints,
  ChannelModels,
  AgentShellUpdate
} from '../../../../../shared/rpc-contract/client-ui/agent-channel-params'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

function service(ctx: RpcContext) {
  if (!isPersonCaller(ctx) || ctx.plugin) {
    throw new InvalidArgumentError('Manage channels from Orca Settings.')
  }
  return ctx.runtime.getAgentChannelService()
}
export const AGENT_CHANNEL_METHODS = [
  defineMethod({
    name: 'settings.agentShell.get',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, ctx) => {
      service(ctx)
      return { enabled: ctx.runtime.getClientSettings().experimentalAgentShell }
    }
  }),
  defineMethod({
    name: 'settings.agentShell.update',
    permission: 'settings-write',
    share: 'not-shared',
    params: AgentShellUpdate,
    handler: async (params, ctx) => {
      service(ctx)
      await ctx.runtime.updateClientSettings({ experimentalAgentShell: params.enabled })
      return { enabled: ctx.runtime.getClientSettings().experimentalAgentShell }
    }
  }),
  defineMethod({
    name: 'settings.agentChannels.get',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, ctx) => service(ctx).settings()
  }),
  defineMethod({
    name: 'settings.agentChannels.update',
    permission: 'settings-write',
    share: 'not-shared',
    params: ChannelUpdate,
    handler: async (params, ctx) => {
      const host = service(ctx)
      await host.update(params)
      return host.settings()
    }
  }),
  defineMethod({
    name: 'settings.agentChannels.getStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, ctx) => service(ctx).getStatus()
  }),
  defineMethod({
    name: 'settings.agentChannels.saveKey',
    permission: 'settings-write',
    share: 'not-shared',
    params: ChannelKey,
    handler: (params, ctx) => service(ctx).saveKey(params.id, params.key)
  }),
  defineMethod({
    name: 'settings.agentChannels.clearKey',
    permission: 'settings-write',
    share: 'not-shared',
    params: ChannelId,
    handler: (params, ctx) => service(ctx).clearKey(params.id)
  }),
  defineMethod({
    name: 'settings.agentChannels.test',
    permission: 'settings-write',
    share: 'not-shared',
    params: ChannelId,
    handler: (params, ctx) => service(ctx).test(params.id)
  }),
  defineMethod({
    name: 'settings.agentChannels.resetStats',
    permission: 'settings-write',
    share: 'not-shared',
    params: OptionalChannelId,
    handler: (params, ctx) => service(ctx).resetStats(params.id)
  }),
  defineMethod({
    name: 'settings.agentChannels.refreshBalance',
    permission: 'settings-write',
    share: 'not-shared',
    params: OptionalChannelId,
    handler: (params, ctx) => service(ctx).refreshBalance(params.id)
  }),
  defineMethod({
    name: 'settings.agentChannels.probeEndpoints',
    permission: 'settings-write',
    share: 'not-shared',
    params: ChannelEndpoints,
    handler: (params, ctx) => service(ctx).probeEndpoints(params.urls)
  }),
  defineMethod({
    name: 'settings.agentChannels.listModels',
    permission: 'settings-write',
    share: 'not-shared',
    params: ChannelModels,
    handler: (params, ctx) => service(ctx).listModels(params)
  })
]
