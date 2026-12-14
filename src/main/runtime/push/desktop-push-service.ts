// Push authenticates with host keys, independent of cloud sign-in; retain gateway registrations and durable cleanup for accountless hosts too.
import type {
  MobilePushTestResult,
  MobilePushRegisterInput,
  MobilePushRegisterResult
} from '../../../shared/notifications/mobile-push-contract'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { privateCloud, privateOrigins } from '../../../shared/private-cloud/instance'
import { PrivateInstanceLifetime } from '../../startup/private-instance-lifetime'
import type { E2EEKeypair } from '../rpc/server/pairing/e2ee-keypair'
import type { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import { PushDispatcher, type PushCoverageRequest } from './push-dispatcher'
import { PushBadgeSync } from './push-badge-sync'
import type { ExecutionHostPushCoverage } from './push-burst-slots'
import { mobilePushTokenDigest } from './push-token-digest'
import {
  storeDevicePushRegistration,
  unregisterDevicePushRegistration,
  unregisterLinkedPushAnchor
} from './linked-push-anchor'
import { sendMobilePushTestNotification } from './push-test-result'
import { PushGatewayClient } from './push-gateway-client'
import { PushRegisterThrottle } from './push-register-throttle'
import {
  readMobilePushDeliveryMode,
  type MobilePushDeliveryMode
} from './mobile-push-delivery-policy'
import type { PushUnregisterOutbox } from './push-unregister-outbox'

import { PushUnregisterDrain } from './push-unregister-drain'

type DesktopPushServiceOptions = {
  runtime: OrcaRuntimeService
  runtimeRpc: OrcaRuntimeRpcServer
  gatewayUrl: string | (() => string)
  /** Inject a gateway client for tests. */
  client?: PushGatewayClient
  /** Inject outbox backoff scheduling for tests. */
  scheduleRetry?: (run: () => void, delayMs: number) => void
  /** Inject the per-device registration bucket for tests. */
  registerThrottle?: PushRegisterThrottle
  /** Asks a mirrored session's execution host which of this host's phones it pushes itself. */
  coverage?: ExecutionHostPushCoverage
}

export class DesktopPushService {
  private readonly runtime: OrcaRuntimeService
  private readonly runtimeRpc: OrcaRuntimeRpcServer
  private readonly registry: DeviceRegistry
  private readonly outbox: PushUnregisterOutbox
  private readonly client: PushGatewayClient
  private readonly dispatcher: PushDispatcher
  private readonly badgeSync: PushBadgeSync
  private readonly deliveryMode: MobilePushDeliveryMode
  private readonly registerThrottle: PushRegisterThrottle
  private readonly drain: PushUnregisterDrain
  private unsubscribe: (() => void) | null = null
  private stopped = false
  private readonly lifetime = privateCloud
    ? new PrivateInstanceLifetime(() => this.stopNetwork())
    : null
  private readonly deviceOperations = new Map<string, Promise<void>>()

  private constructor(
    options: DesktopPushServiceOptions,
    registry: DeviceRegistry,
    keypair: E2EEKeypair
  ) {
    this.runtime = options.runtime
    this.runtimeRpc = options.runtimeRpc
    this.registry = registry
    const gatewayUrl =
      typeof options.gatewayUrl === 'string'
        ? options.gatewayUrl
        : (privateOrigins?.push ?? options.gatewayUrl())
    const client =
      options.client ??
      new PushGatewayClient({
        gatewayUrl,
        keypair,
        ...(this.lifetime && { fetch: this.lifetime.bind('push') })
      })
    this.client = client
    this.outbox = options.runtimeRpc.getPushUnregisterOutbox()
    this.deliveryMode = readMobilePushDeliveryMode()
    this.badgeSync = new PushBadgeSync({ client, registry, runtime: options.runtime })
    this.dispatcher = new PushDispatcher({
      client,
      registry,
      deliveryMode: this.deliveryMode,
      coverage: options.coverage,
      onRegistrationsDropped: () => this.badgeSync.noteRegistrationsChanged()
    })
    this.registerThrottle = options.registerThrottle ?? new PushRegisterThrottle()
    this.drain = new PushUnregisterDrain({
      client,
      registry,
      outbox: this.outbox,
      deviceOperations: this.deviceOperations,
      offline: () => this.offline(),
      requestFlush: () => this.flushUnregisterOutbox(),
      scheduleRetry: options.scheduleRetry
    })
  }

  /** Returns null when the mobile runtime never came up, so there is nothing to push for. */
  static create(options: DesktopPushServiceOptions): DesktopPushService | null {
    const keypair = options.runtimeRpc.getE2EEKeypair()
    const registry = options.runtimeRpc.getDeviceRegistry()
    if (!keypair || !registry) {
      return null
    }
    return new DesktopPushService(options, registry, keypair)
  }

  start(): void {
    // Local opt-out must still enqueue durable deletes while cloud access is suspended.
    this.runtime.setMobilePushRegistrar(this)
    this.lifetime?.arm()
    if (this.lifetime?.blocked()) {
      return
    }
    this.stopped = false
    this.dispatcher.start()
    this.unsubscribe = this.runtime.onNotificationDispatched((event) => {
      this.dispatcher.enqueue(event)
    })
    if (this.deliveryMode !== 'disabled') {
      this.badgeSync.start()
    }
    // Unpairing queues a delete without going through this service; drain on that too.
    this.runtimeRpc.setOnPushUnregisterQueued(() => {
      void this.flushUnregisterOutbox()
    })
    // Deletes queued while the gateway was unreachable — including across restarts.
    void this.flushUnregisterOutbox()
  }

  stop(): void {
    this.lifetime?.stop()
    this.stopNetwork()
    this.runtime.setMobilePushRegistrar(null)
  }

  private stopNetwork(): void {
    this.stopped = true
    this.drain.stop()
    this.dispatcher.stop()
    this.unsubscribe?.()
    this.unsubscribe = null
    this.badgeSync.stop()
    this.runtimeRpc.setOnPushUnregisterQueued(null)
  }

  private offline(): boolean {
    return this.stopped || !!this.lifetime?.blocked()
  }

  test(deviceId: string): Promise<MobilePushTestResult> {
    const device = this.registry.getDevice(deviceId)
    return sendMobilePushTestNotification({
      client: this.client,
      registration: device?.pushRegistration,
      isMobile: device?.scope === 'mobile',
      active: !this.offline() && this.deliveryMode !== 'disabled'
    })
  }

  async register(input: MobilePushRegisterInput): Promise<MobilePushRegisterResult> {
    if (this.offline()) {
      return { registered: false, reason: 'gateway_unreachable' }
    }
    if (this.deliveryMode === 'disabled') {
      return { registered: false, reason: 'gateway_rejected' }
    }
    if (this.registry.getDevice(input.deviceId)?.scope !== 'mobile') {
      return { registered: false, reason: 'not_mobile' }
    }
    // Only registration needs a bucket; unregister is a lookup or one delete per successful register.
    if (!this.registerThrottle.allow(input.deviceId)) {
      return { registered: false, reason: 'throttled' }
    }
    const result = await runKeyedSerializedOperation(this.deviceOperations, input.deviceId, () =>
      this.registerAfterCleanup(input)
    )
    if (result.registered) {
      await this.cleanLinkedAnchor(
        input.deviceId,
        mobilePushTokenDigest(input),
        'same-token'
      ).catch((error: unknown) =>
        console.warn('[push] Failed to clean up superseded anchor push registration:', error)
      )
    }
    return result
  }

  private async registerAfterCleanup(
    input: MobilePushRegisterInput
  ): Promise<MobilePushRegisterResult> {
    if (this.outbox.isUnreadable()) {
      return { registered: false, reason: 'registration_storage_failed' }
    }
    // A stable gateway ID must not inherit a delete from an earlier registration.
    for (const item of this.outbox.pending().filter((entry) => entry.deviceId === input.deviceId)) {
      if (!(await this.drain.deleteQueued(item.reqId, item.registrationId))) {
        this.drain.scheduleFlushRetry()
        return { registered: false, reason: 'gateway_unreachable' }
      }
    }
    if (this.registry.getDevice(input.deviceId)?.scope !== 'mobile') {
      return { registered: false, reason: 'not_mobile' }
    }
    if (this.offline()) {
      return { registered: false, reason: 'gateway_unreachable' }
    }
    const previous = this.registry.getDevice(input.deviceId)?.pushRegistration
    const result = await this.client.registerDevice(input)
    if (!result.ok) {
      return {
        registered: false,
        reason: result.reason === 'unreachable' ? 'gateway_unreachable' : 'gateway_rejected'
      }
    }
    if (this.lifetime?.blocked()) {
      this.outbox.enqueue({ registrationId: result.registrationId, deviceId: input.deviceId })
      return { registered: false, reason: 'gateway_unreachable' }
    }
    const failure = storeDevicePushRegistration(this.registry, input, result.registrationId)
    if (failure) {
      // Gateway accepted an unstorable token; durably queue deletion rather than leak it.
      this.outbox.enqueue({ registrationId: result.registrationId, deviceId: input.deviceId })
    }
    void this.flushUnregisterOutbox()
    if (!failure) {
      this.badgeSync.noteRegistered(result.registrationId, input, previous)
    }
    return failure
      ? { registered: false, reason: failure }
      : { registered: true, registrationId: result.registrationId }
  }

  coveredTokenDigests(request: PushCoverageRequest): Promise<string[]> {
    return this.offline() ? Promise.resolve([]) : this.dispatcher.coveredTokenDigests(request)
  }

  async unregister(deviceId: string): Promise<{ unregistered: boolean }> {
    const onFlush = () => void this.flushUnregisterOutbox()
    const primary = await runKeyedSerializedOperation(this.deviceOperations, deviceId, async () =>
      unregisterDevicePushRegistration({
        registry: this.registry,
        outbox: this.outbox,
        deviceId,
        onFlush
      })
    )
    const anchorUnregistered = await this.cleanLinkedAnchor(
      deviceId,
      primary.tokenDigest,
      'opt-out'
    )
    return { unregistered: primary.unregistered || anchorUnregistered }
  }

  private cleanLinkedAnchor(
    deviceId: string,
    forkTokenDigest: string | undefined,
    mode: 'same-token' | 'opt-out'
  ): Promise<boolean> {
    return unregisterLinkedPushAnchor({
      deviceOperations: this.deviceOperations,
      registry: this.registry,
      outbox: this.outbox,
      deviceId,
      forkTokenDigest,
      mode,
      onFlush: () => void this.flushUnregisterOutbox()
    })
  }

  /** Joining an in-flight drain still waits for the item this call queued. */
  async flushUnregisterOutbox(): Promise<void> {
    if (this.offline()) {
      return
    }
    // Badges reach only a phone's newest row, so a removed row hands them to another one.
    this.badgeSync.request()
    await this.drain.flush()
  }
}
