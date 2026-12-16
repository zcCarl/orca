import { parseAgentChannelModelId } from '../../../shared/agent-channels/agent-channel-model-selection'
import { switchAgyChannel } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { agentChannelRelayEnv } from '../../../shared/agent-channels/agent-channel-types'
import { launchAntigravityChatAuth } from '../../antigravity/antigravity-chat-auth-environment'
import type { AcpLaunchSpec } from './acp-launch-contract'
import type { AcpLaunchInvocationDeps, AcpLaunchSettings } from './acp-launch-invocation'
export function acpChannelAuth(
  baseSpec: AcpLaunchSpec,
  commandSettings: AcpLaunchSettings | undefined,
  deps: AcpLaunchInvocationDeps
) {
  const relayEnv =
    baseSpec.agent === 'antigravity' && deps.chat !== undefined
      ? agentChannelRelayEnv('antigravity', commandSettings, false, deps.selectedChannelModel)
      : {}
  const gateway = relayEnv.GOOGLE_GEMINI_BASE_URL
  const savedAuth = gateway
    ? { method: 'gemini-api-key' as const, channelUrl: new URL(gateway).origin }
    : launchAntigravityChatAuth(baseSpec, commandSettings?.antigravityChatAuth)
  const official =
    baseSpec.agent === 'antigravity' &&
    (parseAgentChannelModelId(deps.selectedChannelModel)?.channelId === null ||
      (!parseAgentChannelModelId(deps.selectedChannelModel) &&
        commandSettings?.agentChannelRelay?.official?.includes('gemini')))
  const auth =
    official && savedAuth?.method === 'gemini-api-key' && savedAuth.channelUrl
      ? switchAgyChannel(savedAuth)
      : savedAuth
  return { auth, relayEnv: gateway ? relayEnv : undefined }
}
