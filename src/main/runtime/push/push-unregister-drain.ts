import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import type { PushGatewayClient } from './push-gateway-client'
import type { PushUnregisterOutbox } from './push-unregister-outbox'

const OUTBOX_RETRY_BASE_MS = 30_000
const OUTBOX_RETRY_MAX_MS = 10 * 60_000

type DrainOptions = {
  deviceOperations: Map<string, Promise<void>>
  client: PushGatewayClient
  registry: DeviceRegistry
  outbox: PushUnregisterOutbox
  offline: () => boolean
  requestFlush: () => Promise<void>
  scheduleRetry: ((run: () => void, delayMs: number) => void) | undefined
}

export class PushUnregisterDrain {
  private flushLoop: Promise<void> | null = null
  private flushRequested = false
  private retryArmed = false
  private retryDelayMs = OUTBOX_RETRY_BASE_MS
  private retryTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly options: DrainOptions) {}

  stop(): void {
    clearTimeout(this.retryTimer)
    this.retryArmed = false
    this.flushRequested = false
  }

  async flush(): Promise<void> {
    this.flushRequested = true
    this.flushLoop ??= this.runFlushLoop()
    await this.flushLoop
  }

  private async runFlushLoop(): Promise<void> {
    try {
      while (this.flushRequested && !this.options.offline()) {
        // Cleared before the pass, so a delete queued mid-drain earns another one.
        this.flushRequested = false
        if (await this.drainPending()) {
          this.scheduleFlushRetry()
        } else {
          this.retryDelayMs = OUTBOX_RETRY_BASE_MS
        }
      }
    } finally {
      // Clear ownership before the runner settles, so a late request starts a new drain.
      this.flushLoop = null
    }
  }

  /** Returns true when the pass left behind an item the gateway may still accept. */
  private async drainPending(): Promise<boolean> {
    let retryable = false
    // Every enqueue requests a flush; the outer loop owns work added during this pass.
    for (const item of this.options.outbox.pending()) {
      if (this.options.offline()) {
        return false
      }
      try {
        const deleted = await runKeyedSerializedOperation(
          this.options.deviceOperations,
          item.deviceId,
          () => {
            // Failed local removal must not delete a still-attached gateway registration.
            if (
              this.options.registry.getDevice(item.deviceId)?.pushRegistration?.registrationId ===
              item.registrationId
            ) {
              return Promise.resolve(false)
            }
            return this.deleteQueued(item.reqId, item.registrationId)
          }
        )
        if (!deleted) {
          retryable = true
        }
      } catch (error) {
        // One bad delete must not strand the rest of the queue.
        console.warn('[push] Failed to drain the push unregister outbox:', error)
        retryable = true
      }
    }
    return retryable
  }

  async deleteQueued(reqId: string, registrationId: string): Promise<boolean> {
    if (this.options.offline()) {
      return false
    }
    if (!this.options.outbox.pending().some((item) => item.reqId === reqId)) {
      return true
    }
    const deleted = await this.options.client.deleteDevice(registrationId)
    if (!deleted || this.options.offline()) {
      return false
    }
    this.options.outbox.remove(reqId)
    return true
  }

  scheduleFlushRetry(): void {
    if (this.retryArmed || this.options.offline()) {
      return
    }
    this.retryArmed = true
    const delayMs = this.retryDelayMs
    this.retryDelayMs = Math.min(delayMs * 2, OUTBOX_RETRY_MAX_MS)
    const run = () => {
      this.retryArmed = false
      void this.options.requestFlush()
    }
    if (this.options.scheduleRetry) {
      this.options.scheduleRetry(run, delayMs)
    } else {
      this.retryTimer = setTimeout(run, delayMs)
      this.retryTimer.unref?.()
    }
  }
}
