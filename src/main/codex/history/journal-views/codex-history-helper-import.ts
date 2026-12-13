import type {
  AgentJournalProducerLinkage,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { readCodexSubagentAnnouncements } from '../../structured/background-work/codex-subagent-activity'
import {
  readCodexThreadItem,
  type CodexThreadItem
} from '../../structured/items/codex-thread-item-identity'

/** The helpers a turn spawned, without restoring it. */
export function announceSpawns(
  turn: Record<string, unknown>,
  threadId: string,
  onSpawn?: (childThreadId: string, turnId: string, item: CodexThreadItem) => void
): void {
  if (!onSpawn || !Array.isArray(turn.items)) {
    return
  }
  for (const raw of turn.items) {
    const item = readCodexThreadItem(raw)
    if (!item) {
      continue
    }
    for (const announcement of readCodexSubagentAnnouncements(item, threadId)) {
      if (announcement.spawned) {
        onSpawn(announcement.agentThreadId, String(turn.id), item)
      }
    }
  }
}

/**
 * A helper (subagent) thread imported from Codex's history: its rows carry its producer linkage,
 * as the live translator writes them, and it has no turn rows of its own (its turns aren't drawn
 * in the chat's timeline).
 */
export type CodexHistoryHelper = {
  /** Where a turn's new rows sit, by its start (seconds): the chat's turn running then, as live. */
  turnScope: (startedAt: unknown) => AgentJournalTurnScope
  /** Its linkage for one of its turns: agentId, the parent that spawned it, and which run. */
  linkage: (turnId: string) => AgentJournalProducerLinkage
  /** Its ancestors' turns: a helper spawned with their context lists them first, as its own. */
  inherited?: ReadonlySet<string>
}

/** A helper row's linkage: its real parent, and a saved row keeps the run the live one named. */
export function codexHelperRowLinkage(
  helper: CodexHistoryHelper,
  turnId: string,
  saved: Pick<AgentJournalRenderItem, 'attempt'> | null
): AgentJournalProducerLinkage {
  const { attempt, ...linkage } = helper.linkage(turnId)
  const run = saved ? saved.attempt : attempt
  return { ...linkage, ...(run !== undefined ? { attempt: run } : {}) }
}
