import type { NativeChatMcpIdentity } from './native-chat-tool-identity'

export function isAgentShellTool(name: string, identity?: NativeChatMcpIdentity): boolean {
  return (
    /^mcp__orca-agent-shell__shell_(run|batch)$/.test(name) ||
    (identity?.server === 'orca-agent-shell' && /^shell_(run|batch)$/.test(identity.tool))
  )
}
