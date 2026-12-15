import { verifiedUpdate } from './verified-update'
import { privateReleases, type PrivateRelease } from '../../../src/shared/private-cloud/releases'
import { privateCloud } from '../../../src/shared/private-cloud/instance'
import * as z from 'zod'
import type { AppUpdateCheckResult, AppUpdateSource } from './app-update-source'
import { isNewerReleaseVersion } from './app-update-source'

const LOOKUP_URL = `https://itunes.apple.com/lookup?bundleId=${privateCloud?.mobileId ?? 'com.stably.orca.mobile'}`

type Fetch = typeof fetch

const lookupSchema = z.looseObject({ results: z.array(z.unknown()) })
const listingSchema = z.looseObject({ version: z.string(), trackViewUrl: z.string() })

// No TestFlight receipt dependency: builds at/ahead of App Store version remain quiet.
export function parseAppStoreLookup(reply: unknown): { version: string; url: string } | null {
  const lookup = lookupSchema.safeParse(reply)
  const listing = listingSchema.safeParse(lookup.success ? lookup.data.results[0] : null)
  return listing.success ? { version: listing.data.version, url: listing.data.trackViewUrl } : null
}

export function selectPrivateIosUpdate(
  entries: PrivateRelease[],
  installedVersion: string
): AppUpdateCheckResult {
  const release = entries.find((r) => r.channel === 'ios')
  if (!release || !isNewerReleaseVersion(release.version, installedVersion)) {
    return verifiedUpdate(entries, { kind: 'current' })
  }
  if (
    !release.store ||
    !/^https:\/\/(?:apps|testflight)\.apple\.com\/[\w/-]+$/.test(release.store) ||
    /\/id6766130217(?:\/|$)/.test(release.store)
  ) {
    throw new Error('untrusted_store_listing')
  }
  return verifiedUpdate(entries, {
    kind: 'available',
    version: release.version,
    url: release.store
  })
}

export function createAppStoreUpdateSource(fetchImpl: Fetch): AppUpdateSource {
  return {
    async check(installedVersion, signal): Promise<AppUpdateCheckResult> {
      if (privateCloud) {
        return selectPrivateIosUpdate(await privateReleases(fetchImpl, signal), installedVersion)
      }
      const reply = await fetchImpl(LOOKUP_URL, { signal })
      if (!reply.ok) {
        throw new Error(`App Store lookup HTTP ${reply.status}`)
      }
      const listing = parseAppStoreLookup(await reply.json())
      return listing && isNewerReleaseVersion(listing.version, installedVersion)
        ? { kind: 'available', version: listing.version, url: listing.url }
        : { kind: 'current' }
    }
  }
}

export const appStoreUpdateSource = createAppStoreUpdateSource((input, init) => fetch(input, init))
