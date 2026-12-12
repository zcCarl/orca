import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { SessionShellService } from './session-shell-service'
import { ShellMcpServer } from './shell-mcp-server'

it('revokes stopped turns and old ownership fences before shell execution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-shell-grant-'))
  let record: AgentSessionRecord = {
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
