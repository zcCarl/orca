import { pinnedInstance, privateInstanceExpired } from '../../../src/shared/private-cloud/instance'
import {
  signedReleaseExpiration,
  signedReleaseIndex,
  type PrivateRelease
} from '../../../src/shared/private-cloud/releases'
import type { AppUpdateCheckResult } from './app-update-source'

let verified: { entries: PrivateRelease[]; url: string | null } | undefined

export function verifiedUpdate(
  entries: PrivateRelease[],
  result: AppUpdateCheckResult
): AppUpdateCheckResult {
  signedReleaseExpiration(entries)
  if (privateInstanceExpired()) {
    throw new Error('private_distribution_unavailable')
  }
  verified = { entries, url: result.kind === 'available' ? result.url : null }
  return result
}

export function canOpenAppUpdate(url: string): boolean {
  if (!pinnedInstance) {
    return true
  }
  if (!verified || verified.url !== url || privateInstanceExpired()) {
    return false
  }
  try {
    signedReleaseExpiration(verified.entries)
    return true
  } catch {
    return false
  }
}

export function verifiedUpdateIndex(url: string | null): string {
  if (!verified || verified.url !== url || privateInstanceExpired()) {
    throw new Error('unconfirmed_mobile_update')
  }
  return signedReleaseIndex(verified.entries)
}
