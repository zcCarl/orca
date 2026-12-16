import { channelKeyId } from '../../shared/agent-channels/channel-provider'
import type {
  AgentChannelBalance,
  AgentChannelRelayStatus
} from '../../shared/agent-channels/agent-channel-status'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { FetchLike } from './agent-channel-health'
import { queryAgentChannelBalance } from './agent-channel-balance'
import { readAgentChannelKey } from './agent-channel-key-store'
// Balances are re-read in the background once a status read finds them older than this.
const BALANCE_MAX_AGE_MS = 5 * 60_000

/** Last balance per channel, refreshed lazily so a status poll never waits on the network. */
export class BalanceBook {
  private readonly balances = new Map<string, AgentChannelBalance>()
  private readonly pending = new Map<string, Promise<void>>()

  constructor(
    private readonly store: Pick<RuntimeStore, 'getSettings'>,
    private readonly fetch: FetchLike
  ) {}

  refresh(id: string): Promise<void> {
    const row = this.store.getSettings().agentChannels?.find((c) => c.id === id)
    if (!row) {
      return Promise.resolve()
    }
    const slot = channelKeyId(row)
    const running = this.pending.get(slot)
    if (running) {
      return running
    }
    const work = (async () => {
      const key = await readAgentChannelKey(slot)
      if (!key) {
        this.balances.delete(slot)
        return
      }
      this.balances.set(
        slot,
        await queryAgentChannelBalance(row.baseUrl, key, this.fetch, Date.now)
      )
    })().finally(() => this.pending.delete(slot))
    this.pending.set(slot, work)
    return work
  }

  async refreshAll(): Promise<void> {
    const ids = (this.store.getSettings().agentChannels ?? []).map((c) => c.id)
    await Promise.all(ids.map((id) => this.refresh(id)))
  }

  /** Adds known balances to a status and starts refreshing stale ones. */
  attach(status: AgentChannelRelayStatus): AgentChannelRelayStatus {
    const now = Date.now()
    const channels = Object.fromEntries(
      Object.entries(status.channels).map(([id, state]) => {
        const row = this.store.getSettings().agentChannels?.find((c) => c.id === id)
        const balance = row ? this.balances.get(channelKeyId(row)) : undefined
        if (state.hasKey && (!balance || now - balance.checkedAt > BALANCE_MAX_AGE_MS)) {
          void this.refresh(id).catch(() => undefined)
        }
        return [id, balance ? { ...state, balance } : state]
      })
    )
    return { ...status, channels }
  }
}
