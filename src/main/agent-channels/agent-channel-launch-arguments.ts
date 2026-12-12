import { agentChannelService } from './agent-channel-service'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'

export async function agentChannelLaunchArguments(
  store: Parameters<typeof agentChannelService>[0],
  agent: string,
  selectedModel?: string
): Promise<string[]> {
  await agentChannelService(store).ready(agent, selectedModel)
  return structuredAgentConfiguredArgs(agent, store.getSettings(), process.platform, selectedModel)
}
