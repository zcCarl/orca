import { privateInstanceExpired, privateOrigins } from '../../shared/private-cloud/instance'
import { PrivateInstanceDeadline } from './private-instance-deadline'

export class PrivateInstanceLifetime {
  private readonly controller = new AbortController()
  private readonly deadline = new PrivateInstanceDeadline(() => {
    this.stop()
    this.onExpired()
  })

  constructor(private readonly onExpired: () => void) {}

  arm(): void {
    if (!this.controller.signal.aborted) {
      this.deadline.arm()
    }
  }

  stop(): void {
    this.deadline.cancel()
    this.controller.abort()
  }

  blocked(): boolean {
    return this.controller.signal.aborted || privateInstanceExpired()
  }

  bind(service: 'auth' | 'connector' | 'push', send = globalThis.fetch): typeof globalThis.fetch {
    if (!privateOrigins) {
      return send
    }
    const origin = privateOrigins[service]
    const reason = service === 'push' ? 'private_push_unavailable' : 'private_connector_unavailable'
    return async (input, init) => {
      const request = typeof input === 'object' && 'url' in input ? input : undefined
      const url = new URL(request?.url ?? String(input))
      if (this.blocked() || url.origin !== origin || origin !== privateOrigins?.[service]) {
        throw new Error(reason)
      }
      const caller = init?.signal ?? request?.signal
      const stopped = this.controller.signal
      const signal = caller ? AbortSignal.any([caller, stopped]) : stopped
      signal.throwIfAborted()
      const response = await send(input, { ...init, signal, redirect: 'error' })
      if (this.blocked() || signal.aborted || origin !== privateOrigins?.[service]) {
        await response.body?.cancel().catch(() => {})
        throw new Error(reason)
      }
      return response
    }
  }
}
