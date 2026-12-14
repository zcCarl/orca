import type { NativeChatToolCallBlock, NativeChatToolResultBlock } from '../native-chat-types'
import { isAgentShellTool } from './agent-shell-identity'
import { shellExecutionCount } from './agent-shell-output'
import { normalizeToolInput } from './native-chat-tool-summary'
import { isRecord } from '../../agent-channels/agent-channel-types'

export const COMMAND_ROUTES = [
  'direct',
  'read',
  'warm',
  'cold',
  'incompatible',
  'bash',
  'pool'
] as const
export type CommandRoute = (typeof COMMAND_ROUTES)[number]

export function commandFallback(route: CommandRoute): boolean {
  return route === 'cold' || route === 'incompatible'
}

export function commandRoute(
  call?: NativeChatToolCallBlock,
  result?: NativeChatToolResultBlock
): CommandRoute | undefined {
  if (!call) {
    return undefined
  }
  if (call.commandRoute && COMMAND_ROUTES.includes(call.commandRoute)) {
    return call.commandRoute
  }
  if (result?.callId && result.callId !== call.callId) {
    return undefined
  }
  if (
    call.name === 'bash' &&
    result?.commandRoute &&
    result.callId &&
    COMMAND_ROUTES.includes(result.commandRoute)
  ) {
    return result.commandRoute
  }
  if (result && call.state !== 'running' && isAgentShellTool(call.name, call.mcpIdentity)) {
    const count = shellExecutionCount(result)
    const input = normalizeToolInput(call.input)
    if (!count || !isRecord(input)) {
      return undefined
    }
    const batch = call.mcpIdentity?.tool === 'shell_batch' || call.name.endsWith('__shell_batch')
    if (
      batch
        ? Array.isArray(input.cmds) && input.cmds.length === count
        : typeof input.cmd === 'string' && count === 1
    ) {
      return 'pool'
    }
  }
  return undefined
}

export function commandRouteLabel(
  route: CommandRoute,
  t: (key: string, fallback: string) => string
): string {
  switch (route) {
    case 'direct':
      return t('commandRoute.direct', 'Accelerated by running the command directly')
    case 'read':
      return t('commandRoute.read', 'Accelerated by reading files directly')
    case 'warm':
      return t('commandRoute.warm', 'Accelerated with prewarmed PowerShell')
    case 'cold':
      return t(
        'commandRoute.cold',
        'Fell back to a new PowerShell process because no prewarmed process was available'
      )
    case 'incompatible':
      return t(
        'commandRoute.incompatible',
        'Fell back to the regular shell because the command or environment was incompatible with acceleration'
      )
    case 'bash':
      return t('commandRoute.bash', 'Accelerated by launching Bash directly')
    case 'pool':
      return t('commandRoute.pool', 'Accelerated with the Bash worker pool')
  }
}
