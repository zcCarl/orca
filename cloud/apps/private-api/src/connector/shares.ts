import {
  ConnectorShareAcceptRequestSchema,
  ConnectorShareDeclineRequestSchema,
  ConnectorShareDeviceRequestSchema,
  ConnectorShareHoldRequestSchema,
  ConnectorShareOfferRequestSchema,
  ConnectorSharesMineSchema,
  type ConnectorHelloRequest
} from '@orca-cloud/connector-contract'
import { setTimeout as wait } from 'node:timers/promises'
import {
  day,
  digest,
  id,
  locked,
  minute,
  one,
  requireThat,
  text,
  type App,
  type DB,
  type Service,
  type SqlRow
} from '../core.js'
import { access } from '../sessions.js'
import { accountKey, bearer, connector, principal, signal, type Principal } from './identity.js'
import { cancelTopic, enqueue, opKey } from './queue.js'
import { wakeUrl } from './wake.js'

export const shareSchema = [
  `CREATE TABLE IF NOT EXISTS cn_shares(share TEXT PRIMARY KEY,host TEXT NOT NULL,bot TEXT NOT NULL,oid TEXT NOT NULL,recipient TEXT,address TEXT,status TEXT NOT NULL,info TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS cn_devices(share TEXT,device TEXT,hash TEXT NOT NULL UNIQUE,PRIMARY KEY(share,device))`,
  `CREATE TABLE IF NOT EXISTS cn_offers(share TEXT,pub TEXT,offer TEXT,did TEXT NOT NULL,PRIMARY KEY(share,pub))`,
  `CREATE TABLE IF NOT EXISTS cn_held(share TEXT,message TEXT,did TEXT NOT NULL,created BIGINT NOT NULL,PRIMARY KEY(share,message))`
]
const visible = `SELECT sh.*,h.seen,h.uid FROM cn_shares sh JOIN cn_hosts h ON sh.host=h.host JOIN sessions ss ON ss.sid=h.sid JOIN profiles pf ON pf.pid=ss.pid AND pf.oid=h.oid JOIN accounts a ON a.uid=h.uid JOIN members m ON m.uid=h.uid AND m.oid=h.oid JOIN members r ON r.uid=sh.recipient AND r.oid=h.oid JOIN accounts b ON b.uid=r.uid WHERE a.disabled=0 AND b.disabled=0 AND ss.until_ms>?`
const fields = (row: SqlRow) => ({ botId: row.bot, shareId: row.share, accountId: row.recipient })
function send(s: Service, tx: DB, row: SqlRow, operation: string, data: object) {
  return enqueue(
    s,
    tx,
    String(row.host),
    'share:' + row.share,
    operation,
    { source: 'orca', externalId: String(row.share) },
    { ...fields(row), ...data }
  )
}
export async function dropShare(tx: DB, row: SqlRow, decline = false) {
  await cancelTopic(tx, String(row.host), 'share:' + row.share)
  for (const table of ['cn_devices', 'cn_offers', 'cn_held'])
    await tx.query(`DELETE FROM ${table} WHERE share=?`, [row.share])
  if (decline) await tx.query("UPDATE cn_shares SET status='declined' WHERE share=?", [row.share])
  else await tx.query('DELETE FROM cn_shares WHERE share=?', [row.share])
  if (row.recipient) await signal(tx, accountKey(row.recipient, row.oid))
}
async function resolve(s: Service, tx: DB, row: SqlRow, uid: string) {
  await tx.query('UPDATE cn_shares SET recipient=? WHERE share=?', [uid, row.share])
  await send(s, tx, { ...row, recipient: uid }, opKey('resolve', row.host, row.share, uid), {
    kind: 'share_resolved',
    email: row.address
  })
  await signal(tx, accountKey(uid, row.oid))
}
export async function syncShares(s: Service, tx: DB, p: Principal, hello: ConnectorHelloRequest) {
  if (!p.oid || !hello.bots) return
  const old = await tx.query('SELECT * FROM cn_shares WHERE host=?', [p.host])
  const listed = new Set<string>()
  const owner = await one(tx, 'SELECT email FROM accounts WHERE uid=?', p.uid)
  for (const bot of hello.bots) {
    if (!hello.features.includes('bots.shares')) continue
    const info = JSON.stringify({
      ownerName: String(hello.ownerName ?? owner?.email ?? hello.hostName).slice(0, 200),
      botName: bot.name,
      botPurpose: bot.botPurpose,
      agentCard: bot.agentCard,
      hostKey: hello.hostKey,
      paused: bot.paused
    })
    for (const item of bot.sharedWith ?? []) {
      const share = item.shareId
      requireThat(!listed.has(share), 409, 'duplicate_share')
      listed.add(share)
      const prev = await one(tx, 'SELECT * FROM cn_shares WHERE share=?', share)
      const uid = 'accountId' in item ? item.accountId : null,
        address = 'email' in item ? item.email : null
      const member = await one(
        tx,
        `SELECT a.uid FROM accounts a JOIN members m ON a.uid=m.uid WHERE m.oid=? AND a.disabled=0 AND a.uid<>? AND ${uid ? 'a.uid' : 'a.email'}=?`,
        p.oid,
        p.uid,
        uid ?? address
      )
      if (prev) {
        requireThat(
          prev.host === p.host &&
            prev.bot === bot.id &&
            (uid ? uid === prev.recipient : address === prev.address),
          409,
          'share_mismatch'
        )
        if (prev.status === 'declined') continue
        if (prev.recipient && (!member || member.uid !== prev.recipient)) {
          await dropShare(tx, prev)
          continue
        }
        if (info !== prev.info) {
          await tx.query('UPDATE cn_shares SET info=? WHERE share=?', [info, share])
          if (prev.recipient) await signal(tx, accountKey(prev.recipient, p.oid))
        }
        if (!prev.recipient && member) await resolve(s, tx, prev, String(member.uid))
        continue
      }
      if (uid && !member) continue
      await tx.query(
        `INSERT INTO cn_shares(share,host,bot,oid,recipient,address,status,info) VALUES(?,?,?,?,?,?,'open',?)`,
        [share, p.host, bot.id, p.oid, uid, address, info]
      )
      if (address && member)
        await resolve(
          s,
          tx,
          { share, bot: bot.id, address, host: p.host, oid: p.oid },
          String(member.uid)
        )
      if (uid) await signal(tx, accountKey(uid, p.oid))
    }
  }
  for (const row of old) if (!listed.has(String(row.share))) await dropShare(tx, row)
}
async function held(tx: DB, share: unknown) {
  const rows = await tx.query(
    `SELECT h.message,d.state,d.result,d.expires FROM cn_held h LEFT JOIN cn_deliveries d ON h.did=d.did WHERE h.share=? AND h.created>? ORDER BY h.created DESC LIMIT 500`,
    [share, Date.now() - day]
  )
  return rows.map((row) => ({
    clientMessageId: row.message,
    state:
      row.result === 'accepted'
        ? 'delivered'
        : ['queued', 'received'].includes(String(row.state)) && Number(row.expires) > Date.now()
          ? 'waiting'
          : 'not_sent'
  }))
}
async function mine(s: Service, tx: DB, p: Principal) {
  const unresolved = await tx.query(
    `SELECT sh.* FROM cn_shares sh JOIN accounts a ON sh.address=a.email JOIN members m ON m.uid=a.uid AND m.oid=sh.oid WHERE a.uid=? AND a.disabled=0 AND sh.oid=? AND sh.recipient IS NULL`,
    [p.uid, p.oid]
  )
  for (const row of unresolved) await resolve(s, tx, row, p.uid)
  const shares = []
  for (const row of await tx.query(
    `${visible} AND sh.recipient=? AND sh.oid=? AND sh.status='open'`,
    [Date.now(), p.uid, p.oid]
  )) {
    const offers = await tx.query(
      'SELECT pub,offer FROM cn_offers WHERE share=? AND offer IS NOT NULL',
      [row.share]
    )
    const info = JSON.parse(String(row.info))
    shares.push({
      ...info,
      shareId: row.share,
      botId: row.bot,
      hostOnline: !info.paused && Number(row.seen) > Date.now() - 5 * minute,
      state: offers.length ? 'ready' : 'needs-accept',
      offers: offers.map((o) => ({ devicePublicKey: o.pub, sealedOffer: o.offer })),
      held: await held(tx, row.share)
    })
  }
  return ConnectorSharesMineSchema.parse({ v: 1, shares })
}
export function shareRoutes(app: App, s: Service) {
  const root = '/v1/shares/:share/',
    hostRoot = '/v1/connector/bots/:bot/shares/:share/'
  app.get('/v1/shares/mine', async (c) => {
    const until = Date.now() + 15000,
      share = c.req.query('waitShare'),
      device = c.req.query('device')
    const token = digest(bearer(c))
    for (;;) {
      const answer = await locked(s.db, async (tx) => {
        const p = (await one(tx, 'SELECT 1 FROM cn_tokens WHERE digest=?', token))
          ? await connector(tx, c)
          : principal(await access(tx, c))
        return mine(s, tx, p)
      })
      const item = answer.shares.find((i) => i.shareId === share)
      if (
        !item ||
        !device ||
        item.offers?.some((o) => o.devicePublicKey === device) ||
        Date.now() >= until ||
        c.req.raw.signal.aborted
      ) {
        c.header('x-orca-wake-url', wakeUrl(s))
        return c.json(answer)
      }
      await wait(500)
    }
  })
  for (const action of ['accept', 'decline'])
    app.post(root + action, async (c) =>
      locked(s.db, async (tx) => {
        const p = await connector(tx, c),
          share = text.parse(c.req.param('share'))
        const row = await one(
          tx,
          `${visible} AND sh.share=? AND sh.recipient=? AND sh.oid=?`,
          Date.now(),
          share,
          p.uid,
          p.oid
        )
        requireThat(row, 404, 'unknown_share')
        if (action === 'decline') {
          ConnectorShareDeclineRequestSchema.parse(await c.req.json())
          if (row.status !== 'declined') {
            await dropShare(tx, row, true)
            await send(s, tx, row, opKey('decline', share), { kind: 'share_declined' })
          }
          return c.json({ status: 'declined' })
        }
        requireThat(row.status === 'open', 404, 'unknown_share')
        const ask = ConnectorShareAcceptRequestSchema.parse(await c.req.json())
        const pending = await one(
          tx,
          `SELECT 1 FROM cn_offers o JOIN cn_deliveries d ON d.did=o.did WHERE o.share=? AND o.pub=? AND d.state IN ('queued','received')`,
          share,
          ask.devicePublicKey
        )
        if (!pending) {
          const { did } = await send(s, tx, row, id(), { kind: 'share_accept', ...ask })
          await tx.query(
            'INSERT INTO cn_offers(share,pub,did) VALUES(?,?,?) ON CONFLICT(share,pub) DO UPDATE SET offer=NULL,did=excluded.did',
            [share, ask.devicePublicKey, did]
          )
        }
        return c.json({ status: 'queued' }, 202)
      })
    )
  for (const endpoint of ['offer', 'devices/:device'])
    app.on(endpoint === 'offer' ? ['PUT'] : ['PUT', 'DELETE'], hostRoot + endpoint, async (c) =>
      locked(s.db, async (tx) => {
        const p = await connector(tx, c),
          share = text.parse(c.req.param('share'))
        const row = await one(
          tx,
          `${visible} AND sh.share=? AND sh.bot=? AND sh.host=? AND sh.status='open'`,
          Date.now(),
          share,
          c.req.param('bot'),
          p.host
        )
        requireThat(row, 404, 'unknown_share')
        if (endpoint === 'offer') {
          const { devicePublicKey, sealedOffer } = ConnectorShareOfferRequestSchema.parse(
            await c.req.json()
          )
          requireThat(
            await one(
              tx,
              'SELECT 1 FROM cn_offers WHERE share=? AND pub=?',
              share,
              devicePublicKey
            ),
            404,
            'unknown_device'
          )
          await tx.query('UPDATE cn_offers SET offer=? WHERE share=? AND pub=?', [
            sealedOffer,
            share,
            devicePublicKey
          ])
          await signal(tx, accountKey(row.recipient, p.oid))
        } else {
          const dev = text.parse(c.req.param('device'))
          if (c.req.method === 'DELETE')
            await tx.query('DELETE FROM cn_devices WHERE share=? AND device=?', [share, dev])
          else {
            const { credentialHash } = ConnectorShareDeviceRequestSchema.parse(await c.req.json())
            await tx.query(
              'INSERT INTO cn_devices(share,device,hash) VALUES(?,?,?) ON CONFLICT(share,device) DO UPDATE SET hash=excluded.hash',
              [share, dev, credentialHash]
            )
          }
        }
        return c.body(null, 204)
      })
    )
  app.on(['GET', 'POST'], root + 'messages', async (c) =>
    locked(s.db, async (tx) => {
      const share = text.parse(c.req.param('share')),
        hash = digest(bearer(c))
      const phone = await one(tx, 'SELECT 1 FROM cn_devices WHERE share=? AND hash=?', share, hash)
      const p = phone ? null : await connector(tx, c)
      const row = await one(tx, `${visible} AND sh.share=? AND sh.status='open'`, Date.now(), share)
      requireThat(
        row && (!p || (row.recipient === p.uid && p.oid === row.oid)),
        404,
        'unknown_share'
      )
      if (c.req.method === 'GET') return c.json({ v: 1, held: await held(tx, share) })
      const info = JSON.parse(String(row.info))
      requireThat(info.hostKey && !info.paused, 409, 'host_not_sharing')
      const body = ConnectorShareHoldRequestSchema.parse(await c.req.json())
      const { did, duplicate } = await send(
        s,
        tx,
        row,
        opKey('hold', share, body.clientMessageId),
        { kind: 'share_send', ...body }
      )
      if (!duplicate)
        await tx.query('INSERT INTO cn_held(share,message,did,created) VALUES(?,?,?,?)', [
          share,
          body.clientMessageId,
          did,
          Date.now()
        ])
      return c.json({ status: duplicate ? 'duplicate' : 'held' })
    })
  )
}
