import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as app from '../../shared/app-lifecycle/app-environment'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { SessionShellService } from './session-shell-service'
import { ShellMcpServer } from './shell-mcp-server'

function fixture(root: string): AgentSessionRecord {
  return {
    schemaVersion: 2,
    sessionId: 'shell-test',
    provider: 'codex',
    providerHandleChain: [],
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder',
      workspaceKind: 'folder'
    },
    accountHome: { variable: 'CODEX_HOME', path: root },
    permissionMode: 'full-access',
    lease: {
      sessionId: 'shell-test',
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'test',
      claimStatus: 'live',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: 0,
    updatedAt: 0
  }
}

it('revokes stopped turns and old ownership fences before shell execution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-shell-grant-'))
  let record = fixture(root)
  const service = new SessionShellService({
    enabled: () => true,
    getRecord: () => record,
    readOnly: () => false,
    environment: async () => process.env
  })
  const server = new ShellMcpServer(service)
  try {
    const token = service.offer(record, root)!
    const endpoint = await server.origin()
    const request = { cmds: ['printf accepted'], timeoutMs: 5000, maxBytes: 100 }
    expect((await fetch(endpoint, { method: 'POST' })).status).toBe(403)
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'shell_run', arguments: { cmd: 'printf protocol-ok' } }
      })
    })
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('protocol-ok')
    service.endTurn(record.sessionId, true)
    await expect(service.run(token, request)).rejects.toThrow()
    service.beginTurn(record.sessionId)
    expect((await service.run(token, request)).results[0].output).toBe('accepted')
    record = { ...record, lease: { ...record.lease, runtimeFence: 2 } }
    expect(service.authorized(token)).toBe(false)
    await expect(service.run(token, request)).rejects.toThrow('ended')
    service.recheck()
    expect(service.authorized(token)).toBe(false)
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
  await expect(server.origin()).rejects.toThrow('closed')
})

it.runIf(process.platform === 'win32').each([false, true])(
  'pins the host CLI in Git Bash without inheriting credentials or a caller (packaged=%s)',
  async (packaged) => {
    const root = await mkdtemp(join(tmpdir(), 'orca shell 测试-'))
    const data = join(root, 'profile')
    const resources = join(root, 'resources')
    const bin = join(packaged ? resources : join(data, 'cli'), 'bin')
    const launcher = join(bin, packaged ? 'orca.exe' : 'orca-dev.cmd')
    const record = fixture(root)
    const service = new SessionShellService({
      enabled: () => true,
      getRecord: () => record,
      readOnly: () => false,
      environment: async () => ({
        ...process.env,
        ORCA_AGENT_SESSION_ID: 'other',
        ORCA_TERMINAL_HANDLE: 'other',
        orca_pairing_code: 'foreign',
        ORCA_USER_DATA_PATH: 'other',
        ORCA_CLI_COMMAND: 'other',
        ORCA_AGENT_SESSION_SPAWN_TOKEN: 'other',
        ORCA_MCP_TOKEN: 'other',
        ORCA_ENVIRONMENT: 'remote',
        OPENAI_API_KEY: 'other',
        ANTHROPIC_AUTH_TOKEN: 'other',
        BASH_ENV: 'other'
      })
    })
    const previous = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    try {
      await mkdir(bin, { recursive: true })
      await mkdir(data, { recursive: true })
      await (packaged
        ? copyFile(process.execPath, launcher)
        : writeFile(launcher, '@echo off\r\necho dev-launcher\r\n'))
      Object.defineProperty(process, 'resourcesPath', { configurable: true, value: resources })
      vi.spyOn(app, 'hasAppEnvironment').mockReturnValue(true)
      vi.spyOn(app, 'getAppEnvironment').mockReturnValue({
        isPackaged: () => packaged,
        getPath: () => data,
        getVersion: () => '1',
        getAppPath: () => root,
        getAppMetrics: () => [],
        onWillQuit: () => {},
        exit: () => {}
      })
      const token = service.offer(record, root)!
      const request = {
        cmds: [
          'printf "%s\\n" "$ORCA_CLI_COMMAND" "$ORCA_USER_DATA_PATH" "$ORCA_STRUCTURED_SESSION"; command -v orca >/dev/null && orca -p 123+456',
          '"$ORCA_CLI_COMMAND" -p 123+456',
          'printf "%s" "$ORCA_AGENT_SESSION_ID$ORCA_TERMINAL_HANDLE$orca_pairing_code$ORCA_ENVIRONMENT$ORCA_AGENT_SESSION_SPAWN_TOKEN$ORCA_MCP_TOKEN$OPENAI_API_KEY$ANTHROPIC_AUTH_TOKEN$BASH_ENV"',
          'cygpath -w "${PATH%%:*}"'
        ],
        timeoutMs: 10000,
        maxBytes: 4096
      }
      const { results } = await service.run(token, request)
      expect(results.map((r) => r.exitCode)).toEqual([0, 0, 0, 0])
      expect(results[0].output.trim().split(/\r?\n/)).toEqual([
        launcher,
        data,
        '1',
        packaged ? '579' : 'dev-launcher'
      ])
      expect(results[1].output.trim()).toBe(packaged ? '579' : 'dev-launcher')
      expect(results[2].output).toBe('')
      expect(results[3].output.trim().toLowerCase()).toBe(bin.toLowerCase())
      const limited = { ...record, permissionMode: 'ask' }
      const other = new SessionShellService({
        enabled: () => true,
        getRecord: () => limited,
        readOnly: () => false,
        environment: async () => process.env
      })
      try {
        await expect(
          other.run(other.offer(limited, root)!, { ...request, cmds: ['orca status'] })
        ).rejects.toThrow()
      } finally {
        await other.close()
      }
    } finally {
      await service.close()
      vi.restoreAllMocks()
      if (previous) {
        Object.defineProperty(process, 'resourcesPath', previous)
      } else {
        Reflect.deleteProperty(process, 'resourcesPath')
      }
      await rm(root, { recursive: true, force: true })
    }
  }
)
