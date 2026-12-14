import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { dirname, join } from 'node:path'
import type { AgentChannelProtocol } from '../../../shared/agent-channels/agent-channel-types'
import {
  parseAgentChannelModelId,
  PREFERRED_CHANNEL
} from '../../../shared/agent-channels/agent-channel-model-selection'
import { receiptPath, responseKey } from '../../agent-channels/channel-receipts'
import type { UsageChannel } from '../../../shared/agent-usage/analytics/usage-channel'
import SyncDatabase from '../../sqlite/sync-database'

const unknown = { key: 'unknown' }
function assign(index: Map<string, UsageChannel>, key: string, value: UsageChannel): void {
  const prev = index.get(key)
  index.set(key, prev && prev.key !== value.key ? unknown : value)
}

function readLockedTurns(dir: string, names: Map<string, string>): Map<string, UsageChannel> {
  const turns = new Map<string, UsageChannel>()
  try {
    const db = new SyncDatabase(join(dir, 'agent-session-domain.db'), {
      readonly: true,
      fileMustExist: true,
      timeout: 100
    })
    try {
      const stmt = db.prepare(`SELECT codex_thread_id, codex_turn_id,
     json_extract(facts_json,'$.admission.options.model') AS selection
     FROM journal_submission_attempts WHERE codex_thread_id IS NOT NULL AND codex_turn_id IS NOT NULL`)
      for (const row of stmt.iterate()) {
        const key = JSON.stringify([row.codex_thread_id, row.codex_turn_id])
        try {
          const id = parseAgentChannelModelId(
            typeof row.selection === 'string' ? row.selection : undefined
          )?.channelId
          assign(
            turns,
            key,
            id === null
              ? { key: 'official', fromSelection: true }
              : id && id !== PREFERRED_CHANNEL
                ? { key: `channel:${id}`, name: names.get(id), fromSelection: true }
                : unknown
          )
        } catch {
          assign(turns, key, unknown)
        }
      }
    } finally {
      db.close()
    }
  } catch {
    turns.clear()
  }
  return turns
}

export type UsageChannelIndex = {
  at: number
  lookup: (
    hash?: string,
    threadId?: string,
    turnId?: string | null,
    provider?: string
  ) => UsageChannel
}

/** Run only on the scanning host. Never substitute today's preferred channel for a routed turn. */
export async function readUsageChannels(
  cachePath: string,
  protocol: AgentChannelProtocol
): Promise<UsageChannelIndex> {
  const at = Date.now(),
    dir = dirname(cachePath)
  const names = new Map<string, string>()
  try {
    const data: unknown = JSON.parse(await readFile(join(dir, 'agent-channel-names.json'), 'utf8'))
    if (Array.isArray(data)) {
      for (const row of data) {
        if (Array.isArray(row) && typeof row[0] === 'string' && typeof row[1] === 'string') {
          names.set(row[0], row[1])
        }
      }
    }
  } catch {
    /* Older hosts have no channel directory. */
  }
  const byResponse = new Map<string, UsageChannel>()
  try {
    const lines = createInterface({
      input: createReadStream(receiptPath(dir, protocol)),
      crlfDelay: Infinity
    })
    for await (const line of lines) {
      try {
        const row: unknown = JSON.parse(line)
        if (
          Array.isArray(row) &&
          typeof row[0] === 'string' &&
          typeof row[1] === 'string' &&
          typeof row[2] === 'string'
        ) {
          assign(byResponse, row[0], {
            key: `channel:${row[1]}`,
            name: names.get(row[1]) ?? row[2]
          })
        }
      } catch {
        /* A partial last line can be read on the next scan. */
      }
    }
  } catch {
    /* No relay history on this host. */
  }
  const turns = protocol === 'openai' ? readLockedTurns(dir, names) : undefined
  return {
    at,
    lookup(hash, threadId, turnId, provider) {
      const receipt = hash && byResponse.get(hash)
      if (receipt) {
        return receipt
      }
      const turn = threadId && turnId && turns?.get(JSON.stringify([threadId, turnId]))
      if (
        turn &&
        ((provider === 'orca_channel' && turn.key.startsWith('channel:')) ||
          (provider === 'openai' && turn.key === 'official'))
      ) {
        return turn
      }
      return provider === 'openai' ? { key: 'official' } : unknown
    }
  }
}

export function usageHash(id: unknown): string | undefined {
  return typeof id === 'string' && id.length > 0 && id.length <= 512 ? responseKey(id) : undefined
}

// A scan may open its receipt index while a response is still streaming to the transcript.
export function canReuseChannelScan(file: {
  channelScanAt?: number
  mtimeMs: number
  dailyAggregates: { route?: UsageChannel }[]
}): boolean {
  const { channelScanAt } = file
  return (
    channelScanAt !== undefined &&
    file.dailyAggregates.every(
      (row) => row.route && (row.route.key !== 'unknown' || file.mtimeMs < channelScanAt - 5000)
    )
  )
}
