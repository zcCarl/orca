import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionRuntimeDeps } from '../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import type { AgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { SessionShellService } from './session-shell-service'
import { ShellMcpServer } from './shell-mcp-server'
import { hostShellEnvironment } from '../runtime/agent-session/environment/structured-agent-shell-environment'

export function wireSessionShell(
  deps: StructuredAgentSessionRuntimeDeps,
  store: AgentSessionRecordStore
) {
  const service = new SessionShellService({
    enabled: () => deps.agentShell?.enabled() === true,
    getRecord: store.getRecord,
    readOnly: (id) => deps.readOnlySession?.(id) != null,
    environment: async (agent) => ({
      ...(await hostShellEnvironment()),
      ...deps.resolveAgentLaunchEnv?.(agent)
    })
  })
  const server = new ShellMcpServer(service)
  let unbind: (() => void) | undefined
  let unwatch: (() => void) | undefined
  const original = deps.resolveSessionToolServers
  const resolve: NonNullable<
    StructuredAgentSessionRuntimeDeps['resolveSessionToolServers']
  > = async (record, cwd, relays, spawnToken) => {
    const tools = (await original?.(record, cwd, relays, spawnToken)) ?? SessionMcpTools.none
    const token = service.offer(record, cwd)
    if (!token) {
      return tools
    }
    return tools.withSessionServer({
      name: 'orca-agent-shell',
      url: await server.origin(),
      transport: 'http',
      headers: { authorization: `Bearer ${token}` }
    })
  }
  return {
    service,
    resolve,
    bindCompletions: (host: StructuredAgentSessionHost) => {
      unbind = store.onRecordsChanged((ids) => service.recheck(ids))
      unwatch = deps.agentShell?.subscribe(() => service.recheck())
      return host.subscribeTurnCompletions({
        id: 'agent-shell-turn-end',
        emit: (event) => {
          if (event.type === 'completion') {
            service.endTurn(event.completion.sessionId, event.completion.outcome !== 'success')
          }
        }
      })
    },
    close: async () => {
      unbind?.()
      unwatch?.()
      await server.close()
    }
  }
}
