import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { subscribeSystemPowerLifecycle } from '../power/system-power-lifecycle'
import { persistReleaseFloor } from './private-release-floor'
import { readFile, rename, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { withFileTransactionLock } from '../filesystem/file-transaction-lock'
import { restoreInstance, privateCloud, pinnedInstance } from '../../shared/private-cloud/instance'
import {
  fetchManifest,
  parseEnvelope,
  signedRevision,
  verifyInstance
} from '../../shared/private-cloud/signed-manifest'

async function cached(file: string) {
  try {
    return parseEnvelope(await readFile(file, 'utf8'))
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'ENOENT')) {
      console.warn('[private-cloud] unavailable cache; using signed build configuration')
    }
    return null
  }
}
export async function stageInstance(file: string, send: typeof fetch = fetch) {
  if (!pinnedInstance) {
    return 'upstream'
  }
  const root = pinnedInstance
  const downloaded = await fetchManifest(root, send)
  return withFileTransactionLock(file, async () => {
    const saved = await cached(file)
    let current = privateCloud ?? root
    if (saved) {
      try {
        const stored = signedRevision(saved, root, root)
        if (stored.revision > current.revision) {
          current = stored
        }
      } catch {
        console.warn('[private-cloud] ignored untrusted or superseded cache')
      }
    }
    const next = verifyInstance(downloaded, root, current)
    if (next.revision === current.revision) {
      return 'current'
    }
    const tmp = `${file}.${randomUUID()}.pending`
    try {
      await writeFile(tmp, JSON.stringify(next.bundle), { flag: 'wx', mode: 0o600, flush: true })
      await rename(tmp, file)
    } finally {
      await rm(tmp, { force: true })
    }
    return 'staged'
  })
}
// A process uses a single service map for its entire lifetime, including reconnect and token renewal.
export async function startPrivateInstance(userDataPath: string) {
  if (!pinnedInstance) {
    return
  }
  persistReleaseFloor(
    join(userDataPath, 'private-cloud', `${pinnedInstance.namespace}.release.json`)
  )
  const file = join(userDataPath, 'private-cloud', `${pinnedInstance.namespace}.json`)
  const data = await cached(file)
  if (data) {
    try {
      restoreInstance(data)
    } catch {
      console.warn('[private-cloud] rejected cached deployment; using signed build configuration')
    }
  }
  startManifestChecks(file)
}

function startManifestChecks(file: string): void {
  const hour = 3_600_000
  let due = 0
  let failures = 0
  let checking = false
  let suspended = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  function schedule() {
    clearTimeout(timer)
    if (stopped || suspended || checking) {
      return
    }
    const delay = due - Date.now()
    if (delay > 0) {
      timer = setTimeout(schedule, Math.min(delay, 24 * hour))
      timer.unref()
      return
    }
    checking = true
    void stageInstance(file)
      .then(
        () => {
          failures = 0
        },
        () => {
          failures = Math.min(6, failures + 1)
          console.warn(
            '[private-cloud] update unavailable or untrusted; keeping current service origins'
          )
        }
      )
      .finally(() => {
        checking = false
        const retry = Math.min(24 * hour, hour * 2 ** (failures - 1))
        due = Date.now() + (failures ? retry : 6 * hour)
        schedule()
      })
  }
  const unsubscribe = subscribeSystemPowerLifecycle({
    onSuspend() {
      suspended = true
      clearTimeout(timer)
    },
    onResume() {
      suspended = false
      schedule()
    }
  })
  if (hasAppEnvironment()) {
    getAppEnvironment().onWillQuit(() => {
      stopped = true
      unsubscribe()
      clearTimeout(timer)
    })
  }
}
