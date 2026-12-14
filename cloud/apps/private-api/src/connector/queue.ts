import {
  CONNECTOR_LIMITS as L,
  ConnectorDeliverySchema as Delivery,
  type ConnectorInboxConversation,
  type ConnectorDelivery,
  type ConnectorAcksRequest
} from '@orca-cloud/connector-contract'
import {
  audit,
  day,
  digest,
  id,
  minute,
  one,
  open,
  requireThat,
  seal,
  type DB,
  type Service,
  type SqlRow
} from '../core.js'
import { signal, type Principal } from './identity.js'

export const queueSchema = [
  `CREATE TABLE IF NOT EXISTS cn_hosts(host TEXT PRIMARY KEY,uid TEXT NOT NULL,mid TEXT NOT NULL,oid TEXT NOT NULL,sid TEXT NOT NULL,hello TEXT NOT NULL,rev BIGINT NOT NULL,watermark BIGINT NOT NULL,first_poll INTEGER NOT NULL,seen BIGINT NOT NULL,sequence_no BIGINT NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS cn_pages(host TEXT,inventory TEXT,idx INTEGER,pages INTEGER NOT NULL,payload TEXT NOT NULL,expires BIGINT NOT NULL,PRIMARY KEY(host,inventory,idx))`,
  `CREATE TABLE IF NOT EXISTS cn_deliveries(did TEXT PRIMARY KEY,host TEXT NOT NULL,topic TEXT NOT NULL,source TEXT NOT NULL,thread TEXT NOT NULL,seq BIGINT NOT NULL,operation TEXT NOT NULL UNIQUE,payload TEXT,created BIGINT NOT NULL,expires BIGINT NOT NULL,state TEXT NOT NULL,lease BIGINT NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,result TEXT,UNIQUE(host,seq))`,
  `CREATE INDEX IF NOT EXISTS cn_delivery_queue ON cn_deliveries(host,state,seq)`,
  `CREATE INDEX IF NOT EXISTS cn_delivery_thread ON cn_deliveries(host,thread,seq,state)`
]
export async function checkHost(tx: DB, p: Principal, rev?: number) {
  const row = await one(tx, 'SELECT * FROM cn_hosts WHERE host=? AND sid=?', p.host, p.sid)
  requireThat(row && (rev === undefined || Number(row.rev) === rev), 409, 'hello_required')
  return row
}
export const opKey = (...parts: unknown[]) => digest(JSON.stringify(parts))
export async function enqueue(
  s: Service,
  tx: DB,
  host: string,
  topic: string,
  operation: string,
  conversation: ConnectorInboxConversation,
  fields: object,
  wait: number = L.requestWaitMs
) {
  const existing = await one(tx, 'SELECT did FROM cn_deliveries WHERE operation=?', operation)
  if (existing) return { did: String(existing.did), duplicate: true }
  const queue = await one(
    tx,
    `SELECT count(*) AS n FROM cn_deliveries WHERE host=? AND state IN ('queued','received')`,
    host
  )
  requireThat(Number(queue?.n) < 2048, 429, 'inbox_full')
  const row = await one(tx, 'SELECT sequence_no FROM cn_hosts WHERE host=?', host)
  requireThat(row, 409, 'hello_required')
  const did = id(),
    seq = Number(row.sequence_no) + 1,
    created = Date.now(),
    expiresAt = created + wait
  const delivery = Delivery.parse({ ...fields, conversation, deliveryId: did, seq, expiresAt })
  const serialized = JSON.stringify(delivery)
  requireThat(Buffer.byteLength(serialized) <= L.maxRequestBytes + 1024, 400, 'request_too_large')
  await tx.query('UPDATE cn_hosts SET sequence_no=? WHERE host=?', [seq, host])
  await tx.query(
    `INSERT INTO cn_deliveries(did,host,topic,source,thread,seq,operation,payload,created,expires,state) VALUES(?,?,?,?,?,?,?,?,?,?,'queued')`,
    [
      did,
      host,
      topic,
      conversation.source,
      conversation.externalId,
      seq,
      operation,
      seal(s, did, serialized),
      created,
      expiresAt
    ]
  )
  await signal(tx, host)
  return { did, duplicate: false }
}
export async function cancelTopic(tx: DB, host: string, topic: string) {
  await tx.query(
    "UPDATE cn_deliveries SET state='cancelled',payload=NULL WHERE host=? AND topic=? AND state IN ('queued','received')",
    [host, topic]
  )
}
export async function settle(tx: DB, p: Principal, body: ConnectorAcksRequest) {
  await checkHost(tx, p, body.helloRev)
  for (const ack of body.acks) {
    const row = await one(
      tx,
      'SELECT * FROM cn_deliveries WHERE host=? AND did=?',
      p.host,
      ack.deliveryId
    )
    if (!row || !Number(row.attempts) || !['queued', 'received'].includes(String(row.state)))
      continue
    if (ack.step === 'received') {
      await tx.query("UPDATE cn_deliveries SET state='received',payload=NULL WHERE did=?", [
        row.did
      ])
      continue
    }
    const result = ack.result.outcome
    await tx.query("UPDATE cn_deliveries SET state='done',result=?,payload=NULL WHERE did=?", [
      result,
      row.did
    ])
    if (row.source === 'webhook')
      await tx.query(
        "UPDATE cn_calls SET state=? WHERE did=? AND state IN ('queued','delivered')",
        [result === 'accepted' ? 'delivered' : result === 'expired' ? 'missed' : 'refused', row.did]
      )
    if (result !== 'accepted') await audit(tx, p.uid, 'connector_' + result, row.did)
    await signal(tx, p.host)
  }
}
export async function expire(tx: DB, now: number) {
  await tx.query(
    `UPDATE cn_deliveries SET state='expired',payload=NULL WHERE state IN ('queued','received') AND expires<=? AND lease<=?`,
    [now, now]
  )
  await tx.query(
    `UPDATE cn_calls SET state='missed' WHERE state IN ('queued','delivered','waiting_capacity') AND did IN (SELECT did FROM cn_deliveries WHERE state='expired')`
  )
  await tx.query('DELETE FROM cn_deliveries WHERE created<?', [now - 7 * day])
}
export async function poll(s: Service, tx: DB, p: Principal, rev: number) {
  const machine = await checkHost(tx, p, rev),
    now = Date.now()
  await tx.query('UPDATE cn_hosts SET first_poll=0,seen=? WHERE host=?', [now, p.host])
  const unsettled = machine.first_poll
    ? (
        await tx.query(
          "SELECT did,source,thread FROM cn_deliveries WHERE host=? AND state='received' AND expires>? ORDER BY seq",
          [p.host, now]
        )
      ).map((d) => ({
        deliveryId: d.did,
        conversation: { source: d.source, externalId: d.thread }
      }))
    : undefined
  const rows = await tx.query(
    `SELECT d.* FROM cn_deliveries d WHERE d.host=? AND d.state='queued' AND d.lease<=? AND d.expires>? AND NOT EXISTS (SELECT 1 FROM cn_deliveries b WHERE b.host=d.host AND b.thread=d.thread AND b.source=d.source AND b.seq<d.seq AND b.state IN ('queued','received') AND b.expires>?) ORDER BY d.seq LIMIT ${L.maxDeliveriesPerPoll}`,
    [p.host, now, now, now]
  )
  const deliveries: ConnectorDelivery[] = []
  let bytes = 0
  for (const row of rows) {
    const raw = open(s, String(row.did), row.payload)
    bytes += Buffer.byteLength(raw)
    if (bytes > L.maxPollDeliveryBytes) break
    if (Number(row.attempts) >= 10) {
      await tx.query("UPDATE cn_deliveries SET state='failed' WHERE did=?", [row.did])
      await audit(tx, p.uid, 'connector_lease_exhausted', row.did)
      continue
    }
    const delivery = Delivery.parse(JSON.parse(raw))
    delivery.expiresAt = Math.min(Number(row.expires), now + L.deliveryTtlMs)
    deliveries.push(delivery)
    await tx.query('UPDATE cn_deliveries SET lease=?,attempts=attempts+1 WHERE did=?', [
      now + L.leaseMs,
      row.did
    ])
    if (row.source === 'webhook')
      await tx.query("UPDATE cn_calls SET state='delivered' WHERE did=? AND state='queued'", [
        row.did
      ])
  }
  return { v: 1, holdMs: 5000, serverNow: now, unsettled, deliveries }
}
