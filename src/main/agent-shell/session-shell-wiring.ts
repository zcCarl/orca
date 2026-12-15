import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionRuntimeDeps } from '../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import type { AgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { SessionShellService, supportsAgentShell } from './session-shell-service'
import { ShellMcpServer } from './shell-mcp-server'
import { closeCommandReceipts } from './command-receipts'
import {
  hostShellEnvironment,
  structuredAgentBaseEnvironment
} from '../runtime/agent-session/environment/structured-agent-shell-environment'

export function wireSessionShell(
  deps: StructuredAgentSessionRuntimeDeps,
  store: AgentSessionRecordStore
) {
  const service = new SessionShellService({
    enabled: () => deps.agentShell?.enabled() === true,
    getRecord: store.getRecord,
    readOnly: (id) => deps.readOnlySession?.(id) != null,
    // The provider overlay includes account and channel credentials, not shell defaults.
    environment: async () =>
      structuredAgentBaseEnvironment({
        shellEnv: await hostShellEnvironment(),
        policy: deps.resolveShellEnvironmentPolicy?.() ?? { inheritAll: true, names: [] }
      })
  })
  const server = new ShellMcpServer(service)
  let unbind: (() => void) | undefined
  let unwatch: (() => void) | undefined
  const original = deps.resolveSessionToolServers
  const started = new Map<string, { on: boolean | 'revoked'; permission: string; token: string }>()
  const enabled = () => deps.agentShell?.enabled() === true
  const outdated = (id: string) => started.has(id) && started.get(id)?.on !== enabled()
  const release = (id: string) => {
    closeCommandReceipts(id)
    started.delete(id)
    service.release(id)
  }
  const resolve: NonNullable<
    StructuredAgentSessionRuntimeDeps['resolveSessionToolServers']
  > = async (record, cwd, relays, spawnToken) => {
    const tools = (await original?.(record, cwd, relays, spawnToken)) ?? SessionMcpTools.none
    const launch = started.get(record.sessionId)
    if (
      !spawnToken ||
      launch?.on !== true ||
      launch.token !== spawnToken ||
      launch.permission !== record.permissionMode
    ) {
      return tools
    }
    const token = service.offer(record, cwd)
    if (!token) {
      return tools
    }
    try {
      return tools.withSessionServer({
        name: 'orca-agent-shell',
        url: await server.origin(),
        transport: 'http',
        headers: { authorization: `Bearer ${token}` }
      })
    } catch {
      service.release(record.sessionId)
      return tools
    }
  }
  const launchDeps: Partial<StructuredAgentSessionRuntimeDeps> = {
    resolveSessionToolServers: resolve,
    ...(deps.agentShell
      ? {
          agentShell: {
            ...deps.agentShell,
            start: (record, token, permission) => {
              if (!supportsAgentShell(record.provider)) {
                return false
              }
              const on = enabled()
              closeCommandReceipts(record.sessionId)
              started.set(record.sessionId, { on, token, permission })
              return on
            }
          },
          // Use the existing handover gate: owed work, open prompts and unacked replay defer retirement.
          launchTools: {
            ...deps.launchTools,
            outdated: (id) => outdated(id) || deps.launchTools?.outdated(id) === true,
            changed: async (id) => outdated(id) || (await deps.launchTools?.changed(id)) === true
          }
        }
      : {})
  }
  return {
    service,
    release,
    launchDeps,
    bindCompletions: (host: StructuredAgentSessionHost) => {
      unbind = store.onRecordsChanged((ids) => service.recheck(ids))
      unwatch = deps.agentShell?.subscribe(() => {
        if (!enabled()) {
          for (const launch of started.values()) {
            if (launch.on === true) {
              launch.on = 'revoked'
            }
          }
        }
        service.recheck()
      })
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
      started.forEach((_, id) => closeCommandReceipts(id))
      unbind?.()
      unwatch?.()
      await server.close()
    }
  }
}
