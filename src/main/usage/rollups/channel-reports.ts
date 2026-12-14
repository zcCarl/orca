import type {
  UsageChannel,
  UsageChannelSpend
} from '../../../shared/agent-usage/analytics/usage-channel'
import type { UsageRoute } from './usage-route'

type Row = { route?: UsageRoute; model: string | null; projectKey: string; projectLabel: string }

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const result = new Map<string, T[]>()
  for (const item of items) {
    const id = key(item),
      group = result.get(id)
    if (group) {
      group.push(item)
    } else {
      result.set(id, [item])
    }
  }
  return result
}

function describeChannel(key: string, data: Row[]): UsageChannel {
  return {
    key,
    name: data.findLast((r) => r.route?.name)?.route?.name,
    fromSelection: data.some((row) => row.route?.fromSelection)
  }
}

export function channelSpend<R extends Row>(
  rows: R[],
  tokens: (row: R) => number,
  price: (rows: R[]) => { estimatedCostUsd: number | null; hasUnpricedModels: boolean }
): UsageChannelSpend[] | undefined {
  if (!rows.length || rows.some((r) => !r.route)) {
    return undefined
  }
  return Array.from(
    groupBy(rows, (row) => row.route!.key),
    ([key, data]) => {
      const { estimatedCostUsd, hasUnpricedModels } = price(data)
      return {
        ...describeChannel(key, data),
        tokens: data.reduce((sum, row) => sum + tokens(row), 0),
        costUsd: estimatedCostUsd,
        partlyUnpriced: hasUnpricedModels && estimatedCostUsd !== null
      }
    }
  ).sort((a, b) => b.tokens - a.tokens)
}

function sessionCount(rows: Row[], key: (item: Row) => string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const [id, group] of groupBy(rows, key)) {
    counts.set(id, new Set(group.map((r) => r.route?.sessionId)).size)
  }
  return counts
}

type Counts = { sessions: number }
type Breakdown = Counts & { key: string }
type ActiveSession = { sessionId: string; lastActiveAt: string; channels?: UsageChannel[] }

/** The normal report still owns the totals. A session which switched routes participates in both views. */
export function channelReports<
  R extends Row,
  S extends Counts,
  D,
  B extends Breakdown,
  A extends ActiveSession
>(
  rows: R[],
  recent: A[],
  limit: number,
  project: (data: R[]) => { summary: S; daily: D[]; modelBreakdown: B[]; projectBreakdown: B[] },
  session: (
    data: R[],
    base: {
      sessionId: string
      lastActiveAt: string
      durationMinutes: number
      projectLabel: string
      model: string | null
      channels: UsageChannel[]
    }
  ) => A
) {
  if (!rows.length || rows.some((r) => !r.route)) {
    return undefined
  }
  const active = new Map(recent.map((row) => [row.sessionId, row]))
  return Array.from(
    groupBy(rows, (row) => row.route!.key),
    ([key, data]) => {
      const channel = describeChannel(key, data)
      const report = project(data)
      const sessions = groupBy(data, (row) => row.route!.sessionId)
      report.summary.sessions = sessions.size
      const models = sessionCount(data, (row) => row.model ?? 'unknown'),
        projects = sessionCount(data, (row) => row.projectKey)
      for (const row of report.modelBreakdown) {
        row.sessions = models.get(row.key) ?? 0
      }
      for (const row of report.projectBreakdown) {
        row.sessions = projects.get(row.key) ?? 0
      }
      const recentSessions = Array.from(sessions, ([sessionId, entries]) => {
        const original = active.get(sessionId)
        if (original) {
          ;(original.channels ??= []).push(channel)
        }
        let first = entries[0]!.route!.first,
          last = entries[0]!.route!.last
        for (const row of entries) {
          if (row.route!.first < first) {
            first = row.route!.first
          }
          if (row.route!.last > last) {
            last = row.route!.last
          }
        }
        return { sessionId, entries, first, last }
      })
        .sort((a, b) => b.last.localeCompare(a.last))
        .slice(0, limit)
        .map(({ sessionId, entries, first, last }) => {
          const start = entries[0]!
          return session(entries, {
            sessionId,
            lastActiveAt: last,
            channels: [channel],
            durationMinutes: Math.max(
              0,
              Math.round((Date.parse(last) - Date.parse(first)) / 60000)
            ),
            model: entries.every((row) => row.model === start.model) ? start.model : 'Mixed models',
            projectLabel: entries.every((row) => row.projectKey === start.projectKey)
              ? start.projectLabel
              : 'Multiple locations'
          })
        })
      return { ...report, channel, recentSessions }
    }
  )
}
