import type { MobileRelayStatus } from '../../../../shared/remote-runtime/relay/mobile-relay-status'
import type { RelayAuthCoordinator } from '../authentication/relay-auth-coordinator'

// Revive dead brokers lacking retry timers without requiring user Retry.
const RELAY_LIVENESS_INTERVAL_MS = 5 * 60_000

export class RelayDemandTimers {
  private expiry: ReturnType<typeof setTimeout> | null = null
  private liveness: ReturnType<typeof setTimeout> | null = null
  private failures = 0

  observe(status: MobileRelayStatus, coordinator: RelayAuthCoordinator): void {
    const ready = coordinator.readiness()
    if (
      status === 'standby' ||
      (!ready.ready &&
        (ready.reason === 'signed_out' ||
          ready.reason === 'not_entitled' ||
          ready.reason === 'identity_changed'))
    ) {
      this.stopLiveness()
      return
    }
    if (ready.ready && this.failures) {
      this.stopLiveness()
    }
    this.watch(coordinator)
  }

  private watch(coordinator: RelayAuthCoordinator): void {
    if (this.liveness) {
      return
    }
    this.liveness = setTimeout(
      () => {
        this.liveness = null
        this.failures = coordinator.getLiveBroker() ? 0 : Math.min(3, this.failures + 1)
        // Arm before recovery: a synchronous expiry or sign-out must cancel this next check too.
        this.watch(coordinator)
        coordinator.ensureLive()
      },
      RELAY_LIVENESS_INTERVAL_MS * 2 ** this.failures
    )
    this.liveness.unref()
  }

  scheduleExpiry(expiresAt: number | null, refresh: () => void): void {
    this.clearExpiry()
    if (expiresAt !== null) {
      this.expiry = setTimeout(refresh, Math.max(1, expiresAt - Date.now() + 1))
    }
  }

  stopLiveness(): void {
    this.failures = 0
    if (this.liveness) {
      clearTimeout(this.liveness)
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
