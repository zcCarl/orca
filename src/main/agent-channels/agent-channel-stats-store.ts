import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isRecord } from '../../shared/agent-channels/agent-channel-types'
import type { AgentChannelStats } from '../../shared/agent-channels/agent-channel-status'
function isStats(value: unknown): value is AgentChannelStats {
  return isRecord(value) && typeof value.requests === 'number'
}

export async function loadStats(path: string): Promise<Record<string, AgentChannelStats>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!isRecord(parsed)) {
      return {}
    }
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([id, stats]) => (isStats(stats) ? [[id, stats]] : []))
    )
  } catch {
    return {}
  }
}

export async function saveStats(
  path: string,
  stats: Record<string, AgentChannelStats>
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.tmp`
  await writeFile(temp, JSON.stringify(stats), 'utf8')
  await rename(temp, path)
}
