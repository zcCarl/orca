import {
  isRecord,
  mapAgentChannelModel,
  type AgentChannel
} from '../../shared/agent-channels/agent-channel-types'
import { readAgentChannelModelRows, type FetchLike } from './agent-channel-health'

export function routingModel(body: Buffer, contentType?: string): string | undefined {
  if (!body.length || !contentType?.includes('json')) {
    return undefined
  }
  try {
    const request: unknown = JSON.parse(body.toString('utf8'))
    return isRecord(request) && typeof request.model === 'string' ? request.model : undefined
  } catch {
    return undefined
  }
}

// Catalogs can be missing on compatible gateways. Absence of a list is not a rejection.
export class AgentChannelCompatibility {
  private readonly listings = new Map<
    string,
    { url: string; expires: number; models: Promise<Set<string> | undefined> }
  >()

  constructor(
    private readonly fetch: FetchLike,
    private readonly now: () => number
  ) {}

  clear(id: string): void {
    this.listings.delete(id)
  }

  async accepts(channel: AgentChannel, key: string, requested: string): Promise<boolean> {
    const target = mapAgentChannelModel(requested, channel)
    if (
      target !== requested ||
      channel.models?.main === target ||
      channel.modelMap?.[requested] === target
    ) {
      return true
    }
    let entry = this.listings.get(channel.id)
    if (!entry || entry.url !== channel.baseUrl || entry.expires <= this.now()) {
      const models = readAgentChannelModelRows(channel, key, this.fetch, AbortSignal.timeout(2500))
        .then((rows) => (rows.size ? new Set(rows.keys()) : undefined))
        .catch(() => undefined)
      entry = { url: channel.baseUrl, expires: this.now() + 120_000, models }
      this.listings.set(channel.id, entry)
    }
    const listed = await entry.models
    return !listed || listed.has(target)
  }
}

export function rejectedModel(body: Buffer): boolean {
  try {
    const reply: unknown = JSON.parse(body.toString('utf8'))
    if (!isRecord(reply)) {
      return false
    }
    const error = isRecord(reply.error) ? reply.error : reply
    return [
      'model_not_found',
      'unsupported_model',
      'model_not_supported',
      'invalid_model'
    ].includes(String(error.code ?? error.type))
  } catch {
    return false
  }
}
