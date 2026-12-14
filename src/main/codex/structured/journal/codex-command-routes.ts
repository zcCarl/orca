import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { CommandRoute } from '../../../../shared/native-chat/tools/command-route'
import { takeCommandRoute } from '../../../agent-shell/command-receipts'
import { codexRelayContinuedItemId } from '../../app-server/codex-relay-item-continuation'
import { codexTurnItemKey, type CodexThreadItem } from '../items/codex-thread-item-identity'
import type { CodexJournalItemNotification } from './codex-structured-journal-contracts'
import { MAX_CODEX_IDENTITY_ENTRIES } from './codex-structured-journal-limits'

/** Keep the receipt across a retried journal append. A new execution starts with no evidence. */
export class CodexCommandRoutes {
  private readonly received = new Map<string, CommandRoute>()

  resolve(
    session: string | undefined,
    thread: string,
    turn: string | null,
    id: string
  ): CommandRoute | undefined {
    if (!session) {
      return undefined
    }
    const call = codexRelayContinuedItemId(id) ?? id
    const key = codexTurnItemKey(thread, turn, call)
    const route = takeCommandRoute(session, thread, call)
    if (!route) {
      return this.received.get(key)
    }
    this.received.set(key, route)
    if (this.received.size > MAX_CODEX_IDENTITY_ENTRIES) {
      this.received.delete(this.received.keys().next().value!)
    }
    return route
  }

  attach(
    session: string,
    event: CodexJournalItemNotification,
    turn: string | null,
    item: CodexThreadItem,
    body: AgentJournalItemBody | null,
    tracked: boolean
  ): void {
    const call = codexRelayContinuedItemId(item.id) ?? item.id
    const key = codexTurnItemKey(event.threadId, turn, call)
    if (event.method === 'item/started' && !tracked) {
      this.received.delete(key)
    }
    if (event.method !== 'item/completed' || body?.kind !== 'tool-call') {
      return
    }
    const route = this.resolve(session, event.threadId, turn, item.id)
    if (item.status === 'declined') {
      this.received.delete(key)
    } else if (route) {
      body.commandRoute = route
    }
  }

  clear(): void {
    this.received.clear()
  }
}
