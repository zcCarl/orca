// Revive dead brokers lacking retry timers without requiring user Retry.
const RELAY_LIVENESS_INTERVAL_MS = 5 * 60_000

export class RelayDemandTimers {
  private expiry: ReturnType<typeof setTimeout> | null = null
  private liveness: ReturnType<typeof setInterval> | null = null

  refresh(ensureLive: () => void): void {
    this.liveness ??= setInterval(ensureLive, RELAY_LIVENESS_INTERVAL_MS)
    this.clearExpiry()
  }

  scheduleExpiry(expiresAt: number | null, refresh: () => void): void {
    this.clearExpiry()
    if (expiresAt !== null) {
      this.expiry = setTimeout(refresh, Math.max(1, expiresAt - Date.now() + 1))
    }
  }

  stopLiveness(): void {
    if (this.liveness) {
      clearInterval(this.liveness)
      this.liveness = null
    }
  }

  private clearExpiry(): void {
    if (this.expiry) {
      clearTimeout(this.expiry)
      this.expiry = null
    }
  }

  stop(): void {
    this.stopLiveness()
    this.clearExpiry()
  }
}
