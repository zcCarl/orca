import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ChannelReceipts } from '../../agent-channels/channel-receipts'
import { parseCodexUsageFile } from '../../codex-usage/codex-rollout-file-parse'
import { readUsageChannels } from './usage-channel-index'

it('partitions a single turn by persisted response identity without counting token records twice', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-usage-channels-'))
  try {
    const receipts = new ChannelReceipts(dir)
    for (const id of ['a', 'b']) {
      const channel = {
        id,
        name: id,
        protocol: 'openai' as const,
        enabled: true,
        baseUrl: 'https://same.invalid'
      }
      receipts.record(channel, `response-${id}`)
      receipts.record(channel, 'ambiguous')
    }
    await receipts.flush()
    const timestamp = '2026-01-01T12:00:00Z'
    const record = (type: string, payload: unknown) => JSON.stringify({ timestamp, type, payload })
    const lines = [
      record('session_meta', { id: 's', model_provider: 'orca_channel' }),
      record('turn_context', { turn_id: 'turn', model: 'same' })
    ]
    let total = 0
    for (const response_id of ['response-a', 'response-b', 'ambiguous', 'missing']) {
      const usage = { input_tokens: 10, output_tokens: 2, cached_input_tokens: 4 }
      lines.push(record('token_usage_record', { turn_id: 'turn', response_id, usage }))
      total++
      lines.push(
        record('event_msg', {
          type: 'token_count',
          info: {
            last_token_usage: usage,
            total_token_usage: {
              input_tokens: 10 * total,
              output_tokens: 2 * total,
              cached_input_tokens: 4 * total
            }
          }
        })
      )
    }
    const path = join(dir, 'session.jsonl')
    await writeFile(path, [...lines, ''].join('\n'))
    const file = await parseCodexUsageFile(path, () => null, {
      channels: await readUsageChannels(path, 'openai')
    })
    expect(file.sessions.map((s) => s.totalTokens)).toEqual([48])
    expect(
      file.dailyAggregates.map((r) => [r.route?.key, r.totalTokens, r.cachedInputTokens])
    ).toEqual([
      ['channel:a', 12, 4],
      ['channel:b', 12, 4],
      ['unknown', 24, 8]
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
