import { randomBytes } from 'node:crypto'
import {
  helloShowsHookRuleGone,
  hookIdOfRule,
  webhookPath,
  WebhookViewSchema,
  type ConnectorHelloRequest,
  type ConnectorWebhookTrigger
} from '@orca-cloud/connector-contract'
import {
  day,
  minute,
  one,
  open,
  requireThat,
  seal,
  type DB,
  type Service,
  type SqlRow
} from '../core.js'
import { cancelTopic } from './queue.js'
import type { Principal } from './identity.js'

export const webhookSchema = [
  `CREATE TABLE IF NOT EXISTS cn_hooks(hook TEXT PRIMARY KEY,host TEXT NOT NULL,uid TEXT NOT NULL,bot TEXT NOT NULL,automation TEXT NOT NULL,created BIGINT NOT NULL,state TEXT NOT NULL,epoch INTEGER NOT NULL DEFAULT 1,generation INTEGER NOT NULL DEFAULT 1,rule TEXT,secret TEXT NOT NULL,previous TEXT,until_ms BIGINT,adapter TEXT,signing TEXT,UNIQUE(host,automation))`,
  `CREATE TABLE IF NOT EXISTS cn_calls(cid TEXT PRIMARY KEY,hook TEXT NOT NULL,uid TEXT NOT NULL,host TEXT NOT NULL,epoch INTEGER NOT NULL,did TEXT,receipt TEXT UNIQUE NOT NULL,received BIGINT NOT NULL,sample INTEGER NOT NULL,envelope TEXT,state TEXT NOT NULL,started BIGINT,run TEXT)`,
  `CREATE INDEX IF NOT EXISTS cn_calls_pending ON cn_calls(hook,state,received)`,
  `CREATE INDEX IF NOT EXISTS cn_calls_budget ON cn_calls(uid,started)`,
  `CREATE TABLE IF NOT EXISTS cn_counts(hook TEXT,bucket BIGINT,kind TEXT,n INTEGER NOT NULL,PRIMARY KEY(hook,bucket,kind))`,
  `CREATE TABLE IF NOT EXISTS cn_ops(operation TEXT PRIMARY KEY,host TEXT NOT NULL,hook TEXT NOT NULL,fingerprint TEXT NOT NULL,answer TEXT NOT NULL,expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS cn_removed(host TEXT,hook TEXT,expires BIGINT NOT NULL,PRIMARY KEY(host,hook))`
]
export const mintKey = () => 'orcawh_' + randomBytes(32).toString('base64url')
export const rawRule = (row: SqlRow): ConnectorWebhookTrigger | undefined =>
  row.rule ? JSON.parse(String(row.rule)) : undefined
export const hookId = () => 'wh_' + randomBytes(8).toString('hex')
export async function hookView(s: Service, tx: DB, row: SqlRow) {
  const last = await one(
    tx,
    'SELECT received,state FROM cn_calls WHERE hook=? ORDER BY received DESC LIMIT 1',
    row.hook
  )
  const pending = await one(
    tx,
    `SELECT count(*) AS n FROM cn_calls WHERE hook=? AND state IN ('queued','delivered','waiting_capacity')`,
    row.hook
  )
  return WebhookViewSchema.parse({
    hookId: row.hook,
    botId: row.bot,
    automationId: row.automation,
    state: row.state,
    epoch: row.epoch,
    hostGen: 1,
    keyGeneration: row.generation,
    adapter: row.adapter,
    url: s.origins.connector + webhookPath(String(row.hook)),
    previousKeyExpiresAt: Number(row.until_ms) > Date.now() ? Number(row.until_ms) : null,
    lastCall: last
      ? { at: Number(last.received), state: last.state, signatureValid: !!row.adapter }
      : null,
    pendingCalls: Number(pending?.n)
  })
}
export async function cancelHook(tx: DB, row: SqlRow) {
  await cancelTopic(tx, String(row.host), 'hook:' + row.hook)
  const n = await one(
    tx,
    `SELECT count(*) AS n FROM cn_calls WHERE hook=? AND state IN ('queued','delivered','waiting_capacity')`,
    row.hook
  )
  await tx.query(
    `UPDATE cn_calls SET state='cancelled',envelope=NULL WHERE hook=? AND state IN ('queued','delivered','waiting_capacity')`,
    [row.hook]
  )
  await tx.query('UPDATE cn_hooks SET epoch=epoch+1 WHERE hook=?', [row.hook])
  return Number(n?.n)
}
export async function removeHook(tx: DB, row: SqlRow) {
  await cancelHook(tx, row)
  await tx.query(
    'INSERT INTO cn_removed(host,hook,expires) VALUES(?,?,?) ON CONFLICT(host,hook) DO NOTHING',
    [row.host, row.hook, Date.now() + 30 * day]
  )
  for (const table of ['cn_ops', 'cn_counts', 'cn_hooks'])
    await tx.query(`DELETE FROM ${table} WHERE hook=?`, [row.hook])
  await tx.query('UPDATE cn_calls SET envelope=NULL WHERE hook=?', [row.hook])
}
export async function syncHooks(tx: DB, p: Principal, hello: ConnectorHelloRequest) {
  const hooks = await tx.query('SELECT * FROM cn_hooks WHERE host=?', [p.host])
  for (const hook of hooks) {
    const rule = hello.triggers?.find(
      (r): r is ConnectorWebhookTrigger =>
        r.source === 'webhook' && hookIdOfRule(r.id) === hook.hook
    )
    if (rule) {
      requireThat(
        rule.automationId === hook.automation && rule.botId === hook.bot,
        409,
        'hook_mismatch'
      )
      const old = rawRule(hook)
      requireThat(!old || rule.rev >= old.rev, 409, 'stale_webhook')
      if (old && rule.rev > old.rev) await cancelHook(tx, hook)
      const paused = hello.bots && !hello.bots.some((b) => b.id === rule.botId && !b.paused)
      const state = paused ? 'orphaned' : hook.state === 'paused' ? 'paused' : 'live'
      if (paused && hook.state === 'live') await cancelHook(tx, hook)
      await tx.query('UPDATE cn_hooks SET rule=?,state=? WHERE hook=?', [
        JSON.stringify(rule),
        state,
        hook.hook
      ])
    } else if (hook.state === 'live' && helloShowsHookRuleGone(hello, String(hook.hook))) {
      await cancelHook(tx, hook)
      await tx.query("UPDATE cn_hooks SET state='orphaned' WHERE hook=?", [hook.hook])
    }
  }
  return (
    await tx.query('SELECT hook FROM cn_removed WHERE host=? AND expires>?', [p.host, Date.now()])
  ).map((r) => String(r.hook))
}
export async function operation(
  s: Service,
  tx: DB,
  p: Principal,
  key: string,
  fingerprint: string,
  run: () => Promise<{ hook: string; answer: object }>
) {
  const prev = await one(tx, 'SELECT * FROM cn_ops WHERE operation=? AND host=?', key, p.host)
  if (prev) {
    requireThat(prev.fingerprint === fingerprint, 409, 'operation_conflict')
    return JSON.parse(open(s, key, prev.answer))
  }
  const result = await run()
  await tx.query(
    'INSERT INTO cn_ops(operation,host,hook,fingerprint,answer,expires) VALUES(?,?,?,?,?,?)',
    [
      key,
      p.host,
      result.hook,
      fingerprint,
      seal(s, key, JSON.stringify(result.answer)),
      Date.now() + day
    ]
  )
  return result.answer
}
export async function collectHooks(tx: DB, now: number) {
  for (const row of await tx.query("SELECT * FROM cn_hooks WHERE state='pending' AND created<?", [
    now - 60 * minute
  ]))
    await removeHook(tx, row)
  await tx.query('UPDATE cn_hooks SET previous=NULL,until_ms=NULL WHERE until_ms<=?', [now])
  await tx.query('DELETE FROM cn_counts WHERE bucket<?', [now - 7 * day])
  await tx.query('UPDATE cn_calls SET envelope=NULL WHERE received<? AND envelope IS NOT NULL', [
    now - 2 * day
  ])
  await tx.query('DELETE FROM cn_calls WHERE received<?', [now - 30 * day])
}
