import { privateCloud } from '../../shared/private-cloud/instance'
import { RelayWallClockTimer } from '../runtime/mobile-cloud-relay/session-lifecycle/relay-wall-clock-timer'

export class PrivateInstanceDeadline {
  private readonly timer = new RelayWallClockTimer()

  constructor(private readonly expire: () => void) {}

  arm(): void {
    const expiresAt = privateCloud?.expiresAt
    this.timer.cancel()
    if (expiresAt === undefined) {
      return
    }
    const remaining = expiresAt - Date.now()
    if (remaining <= 0) {
      this.expire()
      return
    }
    // Long-lived configurations can exceed Node's maximum timer delay.
    this.timer.schedule(Math.min(remaining, 3_600_000), () => this.arm())
  }

  cancel(): void {
    this.timer.cancel()
  }
}
