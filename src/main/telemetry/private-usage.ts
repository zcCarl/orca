import { privateInstanceExpired, privateOrigins } from '../../shared/private-cloud/instance'
import { getMainHttpClient } from '../network/http-client'
import type { EventName } from '../../shared/telemetry/telemetry-event-classification'

const events = new Set<EventName>([
  'app_opened',
  'agent_started',
  'workspace_created',
  'mobile_session_opened'
])
const pending = new Set<AbortController>()
export function cancelPrivateUsage() {
  for (const request of pending) {
    request.abort()
  }
  pending.clear()
}
export function countPrivateEvent(event: EventName) {
  if (!privateOrigins || privateInstanceExpired() || !events.has(event) || pending.size >= 8) {
    return false
  }
  const request = new AbortController()
  pending.add(request)
  const timeout = setTimeout(() => request.abort(), 5000)
  void getMainHttpClient()
    .fetch(`${privateOrigins.support}/v1/telemetry`, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event }),
      signal: request.signal
    })
    .then((r) => r.body?.cancel())
    .catch(() => {})
    .finally(() => {
      clearTimeout(timeout)
      pending.delete(request)
    })
  return true
}
