import { WindowsKillOnCloseJob } from '../windows/windows-kill-on-close-job'

export class WindowsJobs {
  private readonly jobs = new Map<number, WindowsKillOnCloseJob>()

  async attach(pid: number): Promise<void> {
    const job = WindowsKillOnCloseJob.create()
    if (!job || !job.assign(pid)) {
      job?.terminate()
      throw new Error('Unable to contain the command process in a Windows job.')
    }
    this.jobs.set(pid, job)
  }

  async kill(pid: number): Promise<void> {
    this.jobs.get(pid)?.terminate()
    this.jobs.delete(pid)
  }

  close(): void {
    for (const job of this.jobs.values()) {
      job.terminate()
    }
    this.jobs.clear()
  }
}
