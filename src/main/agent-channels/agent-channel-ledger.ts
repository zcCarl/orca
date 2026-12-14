import type {
  AgentChannel,
  AgentChannelProtocol
} from '../../shared/agent-channels/agent-channel-types'
import {
  emptyAgentChannelStats,
  type AgentChannelHealth,
  type AgentChannelStats
} from '../../shared/agent-channels/agent-channel-status'
import type { AgentChannelTokenUsage } from '../../shared/agent-channels/agent-channel-usage'

const AUTH_COOLDOWN_FACTOR = 10

export type AgentChannelLedgerDeps = {
  loadStats?: () => Promise<Record<string, AgentChannelStats>>
  saveStats?: (stats: Record<string, AgentChannelStats>) => Promise<void>
  now: () => number
}

/** Per-channel stats, cooldowns and health; stats persist, cooldowns and health do not. */
export class AgentChannelLedger {
  private stats: Record<string, AgentChannelStats> = {}
  private readonly cooldowns = new Map<string, number>()
  readonly health = new Map<string, AgentChannelHealth>()
  readonly lastServed: Partial<Record<AgentChannelProtocol, string>> = {}
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private loaded: Promise<void> | null = null

  constructor(private readonly deps: AgentChannelLedgerDeps) {}

  load(): Promise<void> {
    this.loaded ??= (this.deps.loadStats?.() ?? Promise.resolve({}))
      .then((stored) => {
        this.stats = { ...stored, ...this.stats }
      })
      .catch((error) => console.warn('[agent-channels] failed to load stats', error))
    return this.loaded
  }

  statsFor(id: string): AgentChannelStats {
    return this.stats[id] ?? emptyAgentChannelStats()
  }

  private stat(id: string): AgentChannelStats {
    return (this.stats[id] ??= emptyAgentChannelStats())
  }

  cooldownUntil(id: string): number {
    return this.cooldowns.get(id) ?? 0
  }

  clearCooldown(id: string): void {
    this.cooldowns.delete(id)
  }

  noteFailover(id: string): void {
    this.stat(id).failovers += 1
  }

  /** A failure before any byte reached the agent: count it and cool the channel down. */
  recordFailure(
    channel: AgentChannel,
    message: string,
    status: number | undefined,
    cooldownSeconds: number
  ): void {
    const s = this.stat(channel.id)
    s.requests += 1
    s.failures += 1
    s.lastError = status ? `HTTP ${status}: ${message}` : message
    s.lastErrorAt = this.deps.now()
    const factor = status === 401 || status === 403 ? AUTH_COOLDOWN_FACTOR : 1
    if (cooldownSeconds > 0) {
      this.cooldowns.set(channel.id, this.deps.now() + cooldownSeconds * 1000 * factor)
    }
    this.scheduleSave()
  }

  recordServed(channel: AgentChannel, latencyMs: number): void {
    const s = this.stat(channel.id)
    s.requests += 1
    s.lastUsedAt = this.deps.now()
    s.lastLatencyMs = latencyMs
    s.totalLatencyMs += latencyMs
  }

  recordOutcome(channel: AgentChannel, error: string | null, usage: AgentChannelTokenUsage): void {
    const { id } = channel
    const s = this.stat(id)
    if (error === null) {
      if (usage.inputTokens || usage.outputTokens) {
        this.lastServed[channel.protocol] = id
      }
      s.inputTokens += usage.inputTokens
      s.outputTokens += usage.outputTokens
      s.successes += 1
      this.cooldowns.delete(id)
    } else {
      s.failures += 1
      s.lastError = error
      s.lastErrorAt = this.deps.now()
    }
    this.scheduleSave()
  }

  recordHealth(id: string, health: AgentChannelHealth): void {
    this.health.set(id, health)
    if (health.ok) {
      this.cooldowns.delete(id)
    }
  }

  reset(id?: string): void {
    if (id) {
      delete this.stats[id]
      this.cooldowns.delete(id)
    } else {
      this.stats = {}
      this.cooldowns.clear()
    }
    this.scheduleSave()
  }

  private scheduleSave(): void {
    if (!this.deps.saveStats || this.saveTimer) {
      return
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.flush()
    }, 2000)
    this.saveTimer.unref?.()
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    await this.deps
      .saveStats?.(this.stats)
      .catch((error) => console.warn('[agent-channels] failed to save stats', error))
  }
}
