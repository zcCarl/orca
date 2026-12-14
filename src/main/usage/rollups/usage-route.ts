import type { UsageChannel } from '../../../shared/agent-usage/analytics/usage-channel'
export type UsageRoute = UsageChannel & {
  sessionId: string
  first: string
  last: string
}

export function routeFor(sessionId: string, timestamp: string, channel: UsageChannel): UsageRoute {
  return { ...channel, sessionId, first: timestamp, last: timestamp }
}

export function mergeRoute(target: { route?: UsageRoute }, source: { route?: UsageRoute }): void {
  const a = target.route,
    b = source.route
  if (!a || !b) {
    return
  }
  target.route = {
    ...a,
    first: a.first < b.first ? a.first : b.first,
    last: a.last > b.last ? a.last : b.last,
    fromSelection: a.fromSelection || b.fromSelection
  }
}
