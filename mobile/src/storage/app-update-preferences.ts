import AsyncStorage from '@react-native-async-storage/async-storage'
import * as z from 'zod'
import { pinnedInstance } from '../../../src/shared/private-cloud/instance'
import { readPrivateReleaseIndex } from '../../../src/shared/private-cloud/releases'
import { selectPrivateAndroidUpdate } from '../app-update/github-release-update-source'
import { selectPrivateIosUpdate } from '../app-update/app-store-update-source'
import { verifiedUpdateIndex } from '../app-update/verified-update'

const prefix = pinnedInstance
  ? `orca:appUpdate:${pinnedInstance.namespace}:${pinnedInstance.mobileId}`
  : 'orca:appUpdate'
const LAST_CHECKED_AT_KEY = `${prefix}:lastCheckedAt`
const LATEST_KEY = `${prefix}:latest`
const DISMISSED_VERSION_KEY = `${prefix}:dismissedVersion`

export type KnownAppUpdate = { readonly version: string; readonly url: string }

export type AppUpdatePreferences = {
  readonly lastCheckedAt: number | null
  readonly latest: KnownAppUpdate | null
  readonly dismissedVersion: string | null
}

export const EMPTY_APP_UPDATE_PREFERENCES: AppUpdatePreferences = {
  lastCheckedAt: null,
  latest: null,
  dismissedVersion: null
}

const knownAppUpdateSchema = z.object({ version: z.string(), url: z.string() })

// Discard only the corrupt field; preserve adjacent check and dismissal state.
function parseLatest(raw: string | null): KnownAppUpdate | null {
  try {
    const parsed = raw ? knownAppUpdateSchema.safeParse(JSON.parse(raw)) : null
    return parsed?.success ? parsed.data : null
  } catch {
    return null
  }
}

export async function loadAppUpdatePreferences(
  platform: string,
  installedVersion: string | null
): Promise<AppUpdatePreferences> {
  try {
    const [[, checkedAt], [, latest], [, dismissed]] = await AsyncStorage.multiGet([
      LAST_CHECKED_AT_KEY,
      LATEST_KEY,
      DISMISSED_VERSION_KEY
    ])
    const lastCheckedAt = checkedAt === null ? null : Number(checkedAt)
    let update: KnownAppUpdate | null
    if (pinnedInstance) {
      if (!latest || !installedVersion || (platform !== 'android' && platform !== 'ios')) {
        return { ...EMPTY_APP_UPDATE_PREFERENCES, dismissedVersion: dismissed }
      }
      try {
        const floor = await AsyncStorage.getItem(
          `private-instance.${pinnedInstance.namespace}.release`
        )
        const entries = await readPrivateReleaseIndex(latest, floor)
        const select = platform === 'ios' ? selectPrivateIosUpdate : selectPrivateAndroidUpdate
        const result = select(entries, installedVersion)
        update = result.kind === 'available' ? { version: result.version, url: result.url } : null
      } catch {
        return { ...EMPTY_APP_UPDATE_PREFERENCES, dismissedVersion: dismissed }
      }
    } else {
      update = parseLatest(latest)
    }
    return {
      lastCheckedAt:
        lastCheckedAt !== null && Number.isFinite(lastCheckedAt) ? lastCheckedAt : null,
      latest: update,
      dismissedVersion: dismissed
    }
  } catch {
    return EMPTY_APP_UPDATE_PREFERENCES
  }
}

export async function saveAppUpdateCheck(checkedAt: number, latest: KnownAppUpdate | null) {
  await AsyncStorage.multiSet([
    [LAST_CHECKED_AT_KEY, String(checkedAt)],
    [
      LATEST_KEY,
      pinnedInstance
        ? verifiedUpdateIndex(latest?.url ?? null)
        : latest
          ? JSON.stringify(latest)
          : ''
    ]
  ])
}

export async function saveDismissedAppUpdateVersion(version: string): Promise<void> {
  await AsyncStorage.setItem(DISMISSED_VERSION_KEY, version)
}

const KEPT_RETIRED_APP_AT_KEY = `${prefix}:keptRetiredAppAt`

/** When the person last chose to keep the retired GitHub app, or null. */
export async function loadKeptRetiredAppAt(): Promise<number | null> {
  try {
    const raw = await AsyncStorage.getItem(KEPT_RETIRED_APP_AT_KEY)
    const keptAt = raw === null ? null : Number(raw)
    return keptAt !== null && Number.isFinite(keptAt) ? keptAt : null
  } catch {
    return null
  }
}

export async function saveKeptRetiredAppAt(keptAt: number): Promise<void> {
  await AsyncStorage.setItem(KEPT_RETIRED_APP_AT_KEY, String(keptAt))
}
