import { registerReleaseFloor, advanceReleaseFloor } from '../../src/shared/private-cloud/releases'
import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  restoreInstance,
  pinnedInstance,
  privateCloud
} from '../../src/shared/private-cloud/instance'
import {
  fetchManifest,
  parseEnvelope,
  verifyInstance
} from '../../src/shared/private-cloud/signed-manifest'

let prepared: Promise<void> | undefined
export function prepareMobileInstance() {
  return (prepared ??= prepare())
}
async function prepare() {
  const root = pinnedInstance
  if (!root) {
    return
  }
  const key = 'private-instance.' + root.namespace
  registerReleaseFloor(async (next) => {
    const floor = key + '.release'
    if (advanceReleaseFloor(await AsyncStorage.getItem(floor), next)) {
      await AsyncStorage.setItem(floor, JSON.stringify(next))
    }
  })
  try {
    const current = await AsyncStorage.getItem(key)
    if (current) {
      restoreInstance(parseEnvelope(current))
    }
  } catch {
    console.warn('[private-cloud] cached mobile configuration unavailable or untrusted')
  }
  void fetchManifest(root)
    .then(async (data) => {
      const active = privateCloud ?? root
      const next = verifyInstance(data, root, active)
      if (next.revision > active.revision) {
        await AsyncStorage.setItem(key, JSON.stringify(next.bundle))
      }
    })
    .catch(() => console.warn('[private-cloud] keeping current mobile service origins'))
}
