import {
  platformSchema,
  retireLinks,
  retireDestinations,
  sweepPlatforms
} from './platform-store.js'
import { day, type DB } from '../core.js'
import { connectorIdentitySchema } from './identity.js'
import { webhookSchema, collectHooks, removeHook } from './hook-store.js'
import { queueSchema, expire } from './queue.js'
import { dropShare, shareSchema } from './shares.js'
import { linearSchema } from './linear-install.js'

export const connectorSchema = [
  ...connectorIdentitySchema,
  ...webhookSchema,
  ...queueSchema,
  ...platformSchema,
  ...linearSchema,
  ...shareSchema
]
export async function retireHost(tx: DB, host: unknown) {
  await retireDestinations(tx, host)
  for (const share of await tx.query('SELECT * FROM cn_shares WHERE host=?', [host]))
    await dropShare(tx, share)
  for (const hook of await tx.query('SELECT * FROM cn_hooks WHERE host=?', [host]))
    await removeHook(tx, hook)
  for (const table of ['cn_hosts', 'cn_pages', 'cn_deliveries', 'cn_ops'])
    await tx.query(`DELETE FROM ${table} WHERE host=?`, [host])
  await tx.query('DELETE FROM cn_signals WHERE target=?', [host])
}
export async function suspendConnector(tx: DB, uid: unknown, sid: unknown) {
  await tx.query('DELETE FROM cn_tokens WHERE sid=?', [sid])
  await tx.query('DELETE FROM cn_trips WHERE sid=?', [sid])
  for (const { host } of await tx.query('SELECT host FROM cn_hosts WHERE uid=? AND sid=?', [
    uid,
    sid
  ])) {
    await tx.query("UPDATE cn_hosts SET sid='',seen=? WHERE host=?", [Date.now(), host])
    await tx.query(
      "UPDATE cn_outbox SET state='cancelled',payload='' WHERE host=? AND state='queued'",
      [host]
    )
    await tx.query('DELETE FROM cn_pages WHERE host=?', [host])
  }
}
export async function retireConnector(tx: DB, uid: unknown, sid?: unknown, oid?: unknown) {
  const args = [uid, ...(sid ? [sid] : []), ...(oid ? [oid] : [])]
  const filter = 'uid=?' + (sid ? ' AND sid=?' : '') + (oid ? ' AND oid=?' : '')
  for (const row of await tx.query(`SELECT host FROM cn_hosts WHERE ${filter}`, args))
    await retireHost(tx, row.host)
  if (!sid) {
    await retireLinks(tx, uid, oid)
    for (const row of await tx.query(
      'SELECT * FROM cn_shares WHERE recipient=?' + (oid ? ' AND oid=?' : ''),
      args
    ))
      await dropShare(tx, row)
    if (!oid) await tx.query('DELETE FROM cn_keys WHERE uid=?', [uid])
  }
  await tx.query(
    'DELETE FROM cn_tokens WHERE sid IN (SELECT sid FROM sessions WHERE uid=?' +
      (sid ? ' AND sid=?' : '') +
      ')' +
      (oid ? ' AND oid=?' : ''),
    args
  )
}
export async function sweepConnector(tx: DB, now: number) {
  await tx.query('DELETE FROM cn_linear_flow WHERE expires<=?', [now])
  for (const row of await tx.query(
    "SELECT DISTINCT uid,sid FROM cn_hosts WHERE sid<>'' AND NOT EXISTS(SELECT 1 FROM sessions s WHERE s.sid=cn_hosts.sid AND s.until_ms>?)",
    [now]
  ))
    await suspendConnector(tx, row.uid, row.sid)
  await tx.query(
    'DELETE FROM cn_sessions WHERE NOT EXISTS (SELECT 1 FROM sessions s WHERE s.sid=cn_sessions.sid)'
  )
  await tx.query('DELETE FROM cn_held WHERE created<?', [now - day])
  for (const table of ['cn_nonces', 'cn_tokens', 'cn_ops', 'cn_pages', 'cn_removed'])
    await tx.query(`DELETE FROM ${table} WHERE expires<=?`, [now])
  await sweepPlatforms(tx, now)
  await collectHooks(tx, now)
  await expire(tx, now)
}
