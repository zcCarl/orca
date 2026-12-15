import type * as RelayStatus from '../../../../shared/remote-runtime/relay/mobile-relay-status'
import type { RelayAccessTokenRefresh } from '../session-lifecycle/relay-session-broker-contract'
import type { RelayAuthContext } from './relay-auth-identity'
import type { CoordinatedRelayBroker } from './relay-coordinated-broker'

export type RelayAuthCoordinatorOptions = {
  readContext: (authOrigin?: string) => Promise<RelayAuthContext | null>
  hasDemand?: (context: RelayAuthContext) => boolean
  openBroker: (input: {
    context: RelayAuthContext
    isCurrent: () => boolean
    refreshAccessToken: (authOrigin?: string) => Promise<RelayAccessTokenRefresh>
  }) => Promise<CoordinatedRelayBroker>
  onStatus: RelayStatus.MobileRelayStatusPublisher
  lingerMs?: number
  onInstanceExpired?: () => void
  random?: () => number
}

export type BrokerOwnership = {
  identityKey: string
  broker: CoordinatedRelayBroker | null
  valid: boolean
}
