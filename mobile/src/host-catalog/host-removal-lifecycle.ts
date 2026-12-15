import { forgetHostInstallation } from '../host-descriptors/direct-pairing-installations'
import type { QueryClient } from '@tanstack/react-query'
import { discardConnectionLogs } from '../diagnostics/connection/persisted-connection-log-store'
import { wipeHostStore } from '../device-store/device-store'
import {
  deleteHostPageCache,
  forgetHostUpdateFailures
} from '../mobile-web-shell/generations/removed-host-shell-cache'
import { removeWithPushPaused } from '../notifications/push-registration'
import { forgetNativeHostQueries } from '../query/native-query-persistence'
import { forgetHostDescriptor } from '../host-descriptors/host-descriptor-store'
import { removeHost } from './host-store'
import { forgetKeptBots } from '../bots/kept-server-bot-listings'
import { forgetBotAvatarClients } from '../bots/bot-avatar-uploads'
import { forgetHostAgentCliUpdates } from '../host-screen/identity/updates/host-agent-cli-updates'
import { forgetHostOrcaUpdate } from '../host-screen/identity/updates/host-orca-update'
import { forgetManagedServerUpdates } from '../host-screen/identity/updates/host-managed-server-update'
import { hostOrcaUpdateKeyOwnedBy } from '../host-screen/identity/updates/host-orca-update-transport'

export function removeHostAndCloseClient(
  hostId: string,
  forgetHostClient: (hostId: string) => void,
  queryClient: QueryClient
): Promise<void> {
  // Keep the authenticated client until push unregisters and the catalog commits.
  return removeWithPushPaused(
    hostId,
    () => removeHost(hostId),
    () => {
      forgetHostClient(hostId)
      forgetRemovedHostData(hostId, queryClient)
    }
  )
}

function forgetRemovedHostData(hostId: string, queryClient: QueryClient): void {
  forgetHostDescriptor(hostId)
  forgetHostInstallation(hostId)
  // Before the wipe, so nothing this world still holds is written back after it.
  forgetNativeHostQueries(queryClient, hostId)
  forgetKeptBots(hostId)
  forgetBotAvatarClients(hostId)
  forgetHostAgentCliUpdates(hostId)
  forgetHostOrcaUpdate(hostId)
  forgetManagedServerUpdates((key) => hostOrcaUpdateKeyOwnedBy(key, hostId), {
    evenIfRunning: true
  })
  // After commit, cache cleanup must not delay/fail removal; later eviction can reclaim failures.
  void forgetHostUpdateFailures(hostId).catch(() => undefined)
  void deleteHostPageCache(hostId).catch(() => undefined)
  void wipeHostStore(hostId).catch(() => undefined)
  void discardConnectionLogs(hostId).catch(() => undefined)
}
