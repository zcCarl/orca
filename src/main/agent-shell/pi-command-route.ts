import { isRecord } from '../../shared/agent-channels/agent-channel-types'
import type { NativeChatToolMetadata } from '../../shared/native-chat/tools/native-chat-tool-identity'

export function piCommandRoute(
  name: unknown,
  result: unknown
): Pick<NativeChatToolMetadata, 'commandRoute'> {
  const route =
    name === 'bash' &&
    isRecord(result) &&
    isRecord(result.details) &&
    result.details.orcaCommandRoute
  return route === 'bash' || route === 'direct' || route === 'incompatible'
    ? { commandRoute: route }
    : {}
}
