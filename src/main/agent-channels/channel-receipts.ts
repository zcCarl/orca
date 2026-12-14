import { createHash } from 'node:crypto'
import { appendFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AgentChannel,
  AgentChannelProtocol
} from '../../shared/agent-channels/agent-channel-types'

export function responseKey(id: string): string {
  return createHash('sha256').update(id).digest('hex')
}

export function receiptPath(dir: string, protocol: AgentChannelProtocol): string {
  return join(dir, `agent-channel-${protocol}-responses.jsonl`)
}

// Keep only the association. The provider log remains the sole source of billable usage.
export class ChannelReceipts {
  private pending = Promise.resolve()
  constructor(private readonly dir: string) {}

  private queue(write: () => Promise<void>): void {
    this.pending = this.pending
      .then(write)
      .catch(() => console.warn('[agent-channels] Usage attribution unavailable'))
  }

  record(channel: AgentChannel, id: string): void {
    const line = JSON.stringify([responseKey(id), channel.id, channel.name])
    this.queue(() =>
      appendFile(receiptPath(this.dir, channel.protocol), `${line}\n`, { mode: 0o600 })
    )
  }

  names(channels: AgentChannel[]): void {
    const path = join(this.dir, 'agent-channel-names.json')
    const data = JSON.stringify(channels.map(({ id, name }) => [id, name]))
    this.queue(async () => {
      const temp = `${path}.${process.pid}.tmp`
      await writeFile(temp, data, { mode: 0o600 })
      await rename(temp, path)
    })
  }

  flush(): Promise<void> {
    return this.pending
  }
}
