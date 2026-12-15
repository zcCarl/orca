import type { LaunchedProcess, ProcessSpec } from '@orca/process-host/process-spec'
import { spawnProcess } from '@orca/process-host'
import { windowsJobObjectApi } from '../../../windows/windows-job-object'
import { spawnSuspendedChildInJob } from '../../../windows/windows-job-suspended-child'

// Assign Git before its helpers start. An abort must also release their open checkout handles.
export function launchGitInJob(spec: ProcessSpec): LaunchedProcess | null {
  const api = process.platform === 'win32' ? windowsJobObjectApi() : null
  if (!api?.spawnSuspendedInJob || !api.releaseJob) {
    return null
  }
  const job = api.createKillOnCloseJob(false)
  if (job === null) {
    return null
  }
  const started = (() => {
    try {
      // Bun's net.connect cannot attach to the suspended launcher's Windows stdio pipes.
      if (process.versions.bun) {
        const child = spawnProcess(spec)
        return {
          child,
          assigned: child.pid !== undefined && api.assignProcessToJob(job, child.pid)
        }
      }
      return spawnSuspendedChildInJob(api, job, spec)
    } catch (error) {
      api.terminateJob(job)
      throw error
    }
  })()
  if (!started) {
    api.releaseJob(job)
    return null
  }
  const launch = { child: started.child, withdrawPendingLaunch: () => started.child.kill() }
  if (!started.assigned) {
    api.releaseJob(job)
    return launch
  }
  let notify: (() => void) | undefined
  let ended = false
  const release = api.releaseJob
  const terminate = (): boolean => {
    if (!ended) {
      ended = api.terminateJob(job)
      if (ended) {
        notify?.()
      } else {
        started.child.kill()
      }
    }
    return ended
  }
  return {
    ...launch,
    ownedGroup: {
      onTerminated(listener) {
        notify = listener
      },
      stop: () => Promise.resolve(terminate()),
      close() {
        if (!ended) {
          ended = release(job)
          if (ended) {
            notify?.()
          } else {
            terminate()
          }
        }
      }
    }
  }
}
