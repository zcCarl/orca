import {
  pinnedInstance,
  privateCloud,
  privateInstanceExpired
} from '../../shared/private-cloud/instance'
import {
  activeCloudSessionScope,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'

export type PairingLifetime = {
  signal: AbortSignal
  current: () => boolean
  stop: () => void
}

// Include starts still waiting on the server: they have no pairing ID to cancel yet.
const pending = new Set<PairingLifetime>()

export function stopTelegramPairings(): void {
  for (const lifetime of pending) {
    lifetime.stop()
  }
}

export function beginTelegramPairing(): PairingLifetime | undefined {
  const scope = activeCloudSessionScope()
  if (pinnedInstance && (!scope || privateInstanceExpired())) {
    return undefined
  }
  const instance = privateCloud
  const controller = new AbortController()
  const { signal } = controller
  const current = (): boolean => {
    if (
      !signal.aborted &&
      pinnedInstance &&
      (instance !== privateCloud || privateInstanceExpired() || scope !== activeCloudSessionScope())
    ) {
      stop()
    }
    return !signal.aborted
  }
  const unsubscribe = onTeamCapabilitiesInvalidated(current)
  const stop = () => {
    pending.delete(lifetime)
    unsubscribe()
    controller.abort()
  }
  const lifetime = { signal, current, stop }
  pending.add(lifetime)
  return lifetime
}
