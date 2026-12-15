import { randomBytes } from 'node:crypto'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionScopeKey } from '../../shared/agent-session/lifecycle/agent-session-record'
import { ShellPool } from './pool'
import { bashEnvironment, findBash } from './environment'
import { sealSharedToolProcessChild } from '../runtime/agent-session/environment/structured-session-child-env'
import {
  restrictedEnvironment,
  restrictedPreparer,
  scopedDirectory,
  type AccessMode
} from './permission'

type Grant = {
  record: AgentSessionRecord
  cwd: string
  mode: AccessMode
  turn: AbortController
  lifetime: AbortController
  pool?: ShellPool
  used: boolean
}

export type ShellRequest = { cmds: string[]; cwd?: string; timeoutMs: number; maxBytes: number }

export class SessionShellService {
  private readonly grants = new Map<string, Grant>()
  private readonly tokens = new Map<string, string>()
  private closed = false
  private warming = false
  private readonly cleaning = new Set<Promise<void>>()

  constructor(
    private readonly deps: {
      enabled: () => boolean
      getRecord: (id: string) => AgentSessionRecord | null
      readOnly: (id: string) => boolean
      environment: () => Promise<NodeJS.ProcessEnv>
    }
  ) {}

  offer(record: AgentSessionRecord, cwd: string): string | null {
    this.release(record.sessionId)
    if (this.closed || !this.deps.enabled() || this.deps.readOnly(record.sessionId)) {
      return null
    }
    if (!supportsAgentShell(record.provider)) {
      return null
    }
    if (!['ask', 'accept-edits', 'auto', 'full-access'].includes(record.permissionMode ?? '')) {
      return null
    }
    const token = randomBytes(32).toString('hex')
    this.grants.set(token, {
      record,
      cwd,
      mode: record.permissionMode === 'full-access' ? 'full' : 'write',
      lifetime: new AbortController(),
      turn: new AbortController(),
      used: false
    })
    this.tokens.set(record.sessionId, token)
    return token
  }

  private current(grant: Grant): boolean {
    const now = this.deps.getRecord(grant.record.sessionId)
    return (
      this.deps.enabled() &&
      !grant.lifetime.signal.aborted &&
      !!now &&
      now.sessionId === grant.record.sessionId &&
      !this.deps.readOnly(now.sessionId) &&
      !now.sleptAt &&
      !now.lease.unreconciled &&
      agentSessionScopeKey(now.location) === agentSessionScopeKey(grant.record.location) &&
      now.permissionMode === grant.record.permissionMode &&
      now.provider === grant.record.provider &&
      now.lease.runtimeFence === grant.record.lease.runtimeFence &&
      (now.lease.claimStatus === 'reserved' || now.lease.claimStatus === 'live')
    )
  }

  authorized(token: string): boolean {
    const grant = this.grants.get(token)
    return !!grant && this.current(grant)
  }

  recheck(ids?: readonly string[]): void {
    for (const id of ids ?? this.tokens.keys()) {
      const token = this.tokens.get(id)
      const grant = token && this.grants.get(token)
      if (grant && !this.current(grant)) {
        this.release(id)
      }
    }
  }

  async prewarm(id: string): Promise<void> {
    if (this.warming || [...this.grants.values()].some((g) => g.pool && !g.used)) {
      return
    }
    const token = this.tokens.get(id)
    const grant = token && this.grants.get(token)
    if (!grant || grant.pool || !this.current(grant)) {
      return
    }
    this.warming = true
    try {
      const { pool } = await this.prepare(grant)
      if (this.current(grant)) {
        pool.prewarm(grant.cwd)
      }
    } catch {
      // A missing Bash is reported by the actual tool call.
    } finally {
      this.warming = false
    }
  }

  endTurn(id: string, interrupted: boolean): void {
    const token = this.tokens.get(id)
    const grant = token && this.grants.get(token)
    if (!grant) {
      return
    }
    grant.turn.abort()
    if (interrupted || !grant.used) {
      this.closePool(grant)
    }
  }

  beginTurn(id: string): void {
    const token = this.tokens.get(id)
    const grant = token && this.grants.get(token)
    if (grant && grant.turn.signal.aborted) {
      grant.turn = new AbortController()
    }
  }

  private async prepare(grant: Grant, signal = grant.turn.signal) {
    const inherited = await this.deps.environment()
    if (!this.current(grant)) {
      throw new Error('Command access changed before execution.')
    }
    signal.throwIfAborted()
    const bash = await findBash(inherited)
    if (!bash) {
      throw new Error('Bash is unavailable on this host. Use the native command tool.')
    }
    const env = await bashEnvironment(bash, inherited)
    signal.throwIfAborted()
    if (!this.current(grant)) {
      throw new Error('Command access changed before execution.')
    }
    if (!grant.pool && [...this.grants.values()].filter((held) => held.pool).length >= 16) {
      throw new Error('Command workers are busy on this host. Use the native command tool.')
    }
    if (!grant.pool) {
      // A shell grant is not an orchestration identity. Pin after Bash normalizes Windows PATH.
      const child =
        grant.mode === 'full'
          ? sealSharedToolProcessChild(env, []).env
          : restrictedEnvironment(env, grant.cwd)
      grant.pool = new ShellPool(bash, child)
    }
    return { pool: grant.pool, bash }
  }

  async run(token: string, request: ShellRequest, cancellation?: AbortSignal) {
    const grant = this.grants.get(token)
    if (!grant || !this.current(grant)) {
      throw new Error('This command grant has ended.')
    }
    const start = performance.now()
    const signal = AbortSignal.any([
      grant.lifetime.signal,
      grant.turn.signal,
      AbortSignal.timeout(request.cmds.length > 1 ? 45_000 : request.timeoutMs),
      ...(cancellation ? [cancellation] : [])
    ])
    const cwd = await scopedDirectory(grant.cwd, request.cwd, grant.mode)
    const { pool, bash } = await this.prepare(grant, signal)
    const scripts =
      grant.mode === 'full'
        ? request.cmds
        : await Promise.all(request.cmds.map(restrictedPreparer(grant.cwd, cwd, bash, signal)))
    signal.throwIfAborted()
    if (!this.current(grant)) {
      throw new Error('Command access changed before execution.')
    }
    grant.used = true
    const results = await pool.runMany(cwd, scripts, request.timeoutMs, request.maxBytes, signal)
    return {
      cwd,
      durationMs: Math.round(performance.now() - start),
      results: results.map(({ result, executionMs }, index) => ({ index, ...result, executionMs }))
    }
  }

  release(id: string): void {
    const token = this.tokens.get(id)
    if (!token) {
      return
    }
    this.tokens.delete(id)
    const grant = this.grants.get(token)
    this.grants.delete(token)
    if (grant) {
      grant.lifetime.abort()
      this.closePool(grant)
    }
  }

  private closePool(grant: Grant): void {
    const pool = grant.pool
    grant.pool = undefined
    if (!pool) {
      return
    }
    const closing = pool.close().finally(() => this.cleaning.delete(closing))
    this.cleaning.add(closing)
    void closing.catch((error: unknown) => console.warn('[agent-shell] cleanup failed', error))
  }

  async close(): Promise<void> {
    this.closed = true
    for (const id of this.tokens.keys()) {
      this.release(id)
    }
    await Promise.allSettled(this.cleaning)
  }
}

export function supportsAgentShell(provider: string): boolean {
  return ['claude', 'codex', 'dsh', 'pi', 'opencode', 'opencode2', 'gemini'].includes(provider)
}
