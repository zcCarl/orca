import { ingressRoutes } from './ingress.js'
import { replyRoutes } from './replies.js'
import { setTimeout as delay } from 'node:timers/promises'
import {
  CONNECTOR_PATHS as paths,
  CONNECTOR_WAKE_FEATURE,
  CONNECTOR_WAKE_MAX_HOLD_MS,
  CONNECTOR_CONTRACT_VERSION,
  ConnectorHelloRequestSchema,
  ConnectorBotPageRequestSchema,
  ConnectorPollRequestSchema,
  ConnectorAcksRequestSchema,
  CONNECTOR_LIMITS,
  type ConnectorHelloRequest
} from '@orca-cloud/connector-contract'
import { locked, one, requireThat, type Service, type App, type DB } from '../core.js'
import { connector, type Principal } from './identity.js'
import { wakeUrl } from './wake.js'
import { poll, settle } from './queue.js'
import { syncHooks } from './hook-store.js'
import { connectRoutes } from './connect.js'
import { linkRoutes } from './links.js'
import { shareRoutes, syncShares } from './shares.js'
import { webhookRoutes } from './webhooks.js'

const features = [
  'bots.pages',
  'slack.teams',
  'triggers.inThread',
  'triggers.people',
  'triggers.except',
  'triggers.own',
  'triggers.github2',
  'triggers.workflows',
  'replies.outbox',
  'prompts.audience',
  'answers.long',
  'webhooks',
  'bots.shares',
  'shareNames'
]
async function inventory(
  tx: DB,
  p: Principal,
  req: ConnectorHelloRequest,
  previous?: ConnectorHelloRequest
) {
  if (!req.botPages) return req.bots ?? previous?.bots
  const { inventoryId, pages } = req.botPages
  const rows = await tx.query(
    'SELECT * FROM cn_pages WHERE host=? AND inventory=? AND pages=? AND expires>? ORDER BY idx',
    [p.host, inventoryId, pages, Date.now()]
  )
  requireThat(rows.length === pages, 409, 'bot_pages_missing')
  await tx.query('DELETE FROM cn_pages WHERE host=? AND inventory=?', [p.host, inventoryId])
  return rows.flatMap(
    (r) => ConnectorBotPageRequestSchema.parse(JSON.parse(String(r.payload))).bots
  )
}
export function connectorRoutes(app: App, s: Service) {
  ingressRoutes(app, s)
  replyRoutes(app, s)
  connectRoutes(app, s)
  linkRoutes(app, s)
  shareRoutes(app, s)
  webhookRoutes(app, s)
  app.put(paths.botPages, async (c) => {
    const body = ConnectorBotPageRequestSchema.parse(await c.req.json())
    return locked(s.db, async (tx) => {
      const p = await connector(tx, c)
      const count = await one(tx, 'SELECT count(*) AS n FROM cn_pages WHERE host=?', p.host)
      requireThat(Number(count?.n) < 3 * CONNECTOR_LIMITS.maxBotPages, 429, 'too_many_pages')
      await tx.query(
        'INSERT INTO cn_pages(host,inventory,idx,pages,payload,expires) VALUES(?,?,?,?,?,?) ON CONFLICT(host,inventory,idx) DO UPDATE SET payload=excluded.payload,pages=excluded.pages,expires=excluded.expires',
        [
          p.host,
          body.inventoryId,
          body.index,
          body.pages,
          JSON.stringify(body),
          Date.now() + CONNECTOR_LIMITS.botPageTtlMs
        ]
      )
      return c.body(null, 204)
    })
  })
  app.put(paths.hello, async (c) => {
    const body = ConnectorHelloRequestSchema.parse(await c.req.json())
    if (body.contract !== CONNECTOR_CONTRACT_VERSION)
      return c.json({ error: 'client_too_old' }, 426)
    return locked(s.db, async (tx) => {
      const p = await connector(tx, c)
      const prev = await one(tx, 'SELECT * FROM cn_hosts WHERE host=?', p.host)
      const bots = await inventory(tx, p, body, prev ? JSON.parse(String(prev.hello)) : undefined)
      if (bots)
        requireThat(new Set(bots.map((b) => b.id)).size === bots.length, 409, 'duplicate_bot')
      const hello = { ...body, bots, botPages: undefined },
        now = Date.now(),
        helloRev = Math.max(Number(prev?.rev ?? 0) + 1, now)
      await tx.query(
        `INSERT INTO cn_hosts(host,uid,mid,oid,sid,hello,rev,watermark,first_poll,seen) VALUES(?,?,?,?,?,?,?,-1,1,?) ON CONFLICT(host) DO UPDATE SET sid=excluded.sid,hello=excluded.hello,rev=excluded.rev,watermark=-1,first_poll=1,seen=excluded.seen`,
        [p.host, p.uid, p.mid, p.oid, p.sid, JSON.stringify(hello), helloRev, now]
      )
      await syncShares(s, tx, p, hello)
      const webhookTombstones = await syncHooks(tx, p, hello)
      const wake = body.features.includes(CONNECTOR_WAKE_FEATURE)
        ? { wakeUrl: wakeUrl(s), safetyPollMs: 60000 }
        : undefined
      return c.json({ helloRev, features, wake, webhookTombstones })
    })
  })
  app.post(paths.poll, async (c) => {
    const { helloRev, holdMs } = ConnectorPollRequestSchema.parse(await c.req.json())
    const until =
      Date.now() + Math.min(CONNECTOR_WAKE_MAX_HOLD_MS, holdMs ?? CONNECTOR_WAKE_MAX_HOLD_MS)
    for (;;) {
      const answer = await locked(s.db, async (tx) => poll(s, tx, await connector(tx, c), helloRev))
      if (
        answer.deliveries.length ||
        answer.unsettled?.length ||
        until <= Date.now() ||
        c.req.raw.signal.aborted
      )
        return c.json(answer)
      await delay(Math.min(until - Date.now(), 500))
    }
  })
  app.post(paths.acks, async (c) => {
    const body = ConnectorAcksRequestSchema.parse(await c.req.json())
    requireThat(body.acks.length <= 100, 400, 'request_too_large')
    await locked(s.db, async (tx) => settle(tx, await connector(tx, c), body))
    return c.body(null, 204)
  })
}
