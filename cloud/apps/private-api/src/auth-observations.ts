import type { App, DB } from './core.js'

type Operation = 'login' | 'refresh'
const counts = () => ({ requests: 0, failures: 0 })
const empty = () => ({ login: counts(), refresh: counts() })
type Bucket = ReturnType<typeof empty>
const windows = new WeakMap<DB, Map<number, Bucket>>()

function recent(db: DB, minute: number) {
  let buckets = windows.get(db)
  if (!buckets) {
    buckets = new Map()
    windows.set(db, buckets)
  }
  for (const index of buckets.keys()) {
    if (index <= minute - 5 || index > minute) buckets.delete(index)
  }
  return buckets
}

export function observeAuthentication(app: App, db: DB) {
  const operations = new Map<string, Operation>([
    ['/v1/web/login', 'login'],
    ['/v1/desktop/auth/session', 'login'],
    ['/v1/desktop/auth/refresh', 'refresh']
  ])
  app.use('*', async (c, next) => {
    const op = c.req.method === 'POST' && operations.get(c.req.path)
    if (!op) return next()
    let success = false
    try {
      await next()
      success = c.res.ok
    } finally {
      const minute = Math.floor(Date.now() / 60000)
      const buckets = recent(db, minute)
      const bucket = buckets.get(minute) ?? empty()
      bucket[op].requests++
      if (!success) bucket[op].failures++
      buckets.set(minute, bucket)
    }
  })
}

export function authenticationSummary(db: DB, now = Date.now()) {
  const result = empty()
  for (const bucket of recent(db, Math.floor(now / 60000)).values()) {
    for (const op of ['login', 'refresh'] as const) {
      result[op].requests += bucket[op].requests
      result[op].failures += bucket[op].failures
    }
  }
  return result
}
