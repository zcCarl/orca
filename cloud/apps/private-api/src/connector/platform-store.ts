import {
  audit,
  day,
  id,
  one,
  open,
  requireThat,
  seal,
  type DB,
  type Service,
  type SqlRow
} from '../core.js'
import { type Principal } from './identity.js'
import { opKey, cancelTopic } from './queue.js'
import type { Binding, Source, TripResult } from './platforms.js'

export const platformSchema = [
  `CREATE TABLE IF NOT EXISTS cn_bot_posts (post_key TEXT PRIMARY KEY, operation TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, created BIGINT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS cn_bot_posts_created ON cn_bot_posts(created)`,
  `CREATE TABLE IF NOT EXISTS cn_legacy_posts (operation TEXT PRIMARY KEY, host TEXT NOT NULL, iid TEXT NOT NULL, created BIGINT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS cn_legacy_posts_host ON cn_legacy_posts(host,iid)`,
  `CREATE TABLE IF NOT EXISTS cn_trips(state_hash TEXT PRIMARY KEY,uid TEXT NOT NULL,oid TEXT NOT NULL,sid TEXT NOT NULL,host TEXT NOT NULL,source TEXT NOT NULL,mode TEXT NOT NULL,bot TEXT,params TEXT NOT NULL,browser TEXT,result_hash TEXT UNIQUE,proof TEXT,expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS cn_links(lid TEXT PRIMARY KEY,uid TEXT NOT NULL,oid TEXT NOT NULL,source TEXT NOT NULL,workspace TEXT NOT NULL,person TEXT NOT NULL,name TEXT NOT NULL,handle TEXT NOT NULL,title TEXT NOT NULL,slug TEXT NOT NULL,created BIGINT NOT NULL,UNIQUE(oid,source,workspace,person))`,
  `CREATE TABLE IF NOT EXISTS cn_installs(iid TEXT PRIMARY KEY,lid TEXT NOT NULL,source TEXT NOT NULL,workspace TEXT NOT NULL,name TEXT NOT NULL,bot_user TEXT NOT NULL,credentials TEXT,metadata TEXT NOT NULL,joined BIGINT,bot TEXT,host TEXT,UNIQUE(lid,workspace))`,
  `CREATE TABLE IF NOT EXISTS cn_events(event_key TEXT PRIMARY KEY,source TEXT NOT NULL,created BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS cn_threads(thread TEXT PRIMARY KEY,iid TEXT NOT NULL,host TEXT NOT NULL,bot TEXT NOT NULL,source TEXT NOT NULL,target TEXT NOT NULL,actor TEXT NOT NULL,linked INTEGER NOT NULL DEFAULT 0,updated BIGINT NOT NULL,turn BIGINT,activity TEXT)`,
  `CREATE TABLE IF NOT EXISTS cn_outbox(operation TEXT PRIMARY KEY,iid TEXT NOT NULL,host TEXT NOT NULL,thread TEXT NOT NULL,payload TEXT NOT NULL,created BIGINT NOT NULL,available BIGINT NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,message TEXT,lease TEXT)`,
  `CREATE INDEX IF NOT EXISTS cn_outbox_queue ON cn_outbox(state,available)`,
  `CREATE TABLE IF NOT EXISTS cn_access(rid TEXT PRIMARY KEY,iid TEXT NOT NULL,host TEXT NOT NULL,bot TEXT NOT NULL,person TEXT NOT NULL,request TEXT NOT NULL,digest TEXT UNIQUE,created BIGINT NOT NULL,expires BIGINT NOT NULL,decision TEXT)`,
  `CREATE TABLE IF NOT EXISTS cn_avatars(host TEXT,bot TEXT,avatar TEXT NOT NULL,PRIMARY KEY(host,bot))`
]
// Pre-receipt outboxes only retain a hash scoped to the old installation.
export async function preserveLegacyPosts(tx: DB) {
  await tx.query(`INSERT INTO cn_legacy_posts(operation,host,iid,created)
    SELECT o.operation,o.host,o.iid,o.created FROM cn_outbox o JOIN cn_installs i ON i.iid=o.iid
    WHERE i.source IN ('slack','linear') AND NOT EXISTS (SELECT 1 FROM cn_bot_posts p WHERE p.operation=o.operation)
    ON CONFLICT(operation) DO NOTHING`)
}
export async function rejectLegacyPost(tx: DB, host: string, postId: string) {
  const previous = await tx.query('SELECT DISTINCT iid FROM cn_legacy_posts WHERE host=?', [host])
  for (let offset = 0; offset < previous.length; offset += 200) {
    const keys = previous
      .slice(offset, offset + 200)
      .map((row) => opKey(host, row.iid, 'post:' + postId))
    const query = `SELECT 1 FROM cn_legacy_posts WHERE operation IN (${keys.map(() => '?').join(',')}) LIMIT 1`
    requireThat(!(await one(tx, query, ...keys)), 409, 'posting_refused')
  }
}
export const installed = `SELECT i.*,l.uid,l.oid,l.person,l.handle,l.name AS username,l.title,l.slug FROM cn_installs i JOIN cn_links l ON i.lid=l.lid JOIN accounts a ON a.uid=l.uid JOIN members m ON m.uid=l.uid AND m.oid=l.oid WHERE a.disabled=0`
export function readBinding(s: Service, row: SqlRow): Binding {
  return {
    ...JSON.parse(String(row.metadata)),
    oauth: row.credentials ? open(s, String(row.iid), row.credentials) : undefined
  }
}
export async function saveBinding(
  s: Service,
  tx: DB,
  lid: string,
  binding: Binding,
  p?: Pick<Principal, 'host'>,
  bot?: string
) {
  const { oauth, ...metadata } = binding
  const iid = opKey(lid, binding.workspace)
  const joined = binding.guild ? null : Date.now()
  const old = await one(tx, 'SELECT * FROM cn_installs WHERE iid=?', iid)
  if (old) await clearInstall(tx, iid)
  const currentBot = bot ?? old?.bot ?? null
  await tx.query(
    'INSERT INTO cn_installs(iid,lid,source,workspace,name,bot_user,credentials,metadata,joined,bot,host) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    [
      iid,
      lid,
      binding.source,
      binding.workspace,
      binding.name,
      binding.botUser,
      oauth ? seal(s, iid, oauth) : null,
      JSON.stringify(metadata),
      old?.joined ?? joined,
      currentBot,
      p?.host ?? old?.host ?? null
    ]
  )
}
export async function saveLink(s: Service, tx: DB, p: Principal, data: TripResult) {
  const { source, identity, workspaceId, workspace } = data
  const prev = await one(
    tx,
    'SELECT * FROM cn_links WHERE oid=? AND source=? AND workspace=? AND person=?',
    p.oid,
    source,
    workspaceId,
    identity.userId
  )
  requireThat(!prev || prev.uid === p.uid, 409, 'already_linked')
  const lid = String(prev?.lid ?? id())
  await tx.query(
    `INSERT INTO cn_links(lid,uid,oid,source,workspace,person,name,handle,title,slug,created) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(lid) DO UPDATE SET name=excluded.name,handle=excluded.handle,title=excluded.title`,
    [
      lid,
      p.uid,
      p.oid,
      source,
      workspaceId,
      identity.userId,
      identity.name,
      identity.handle,
      workspace?.name ?? '',
      workspace?.urlKey ?? '',
      Date.now()
    ]
  )
  if (source !== 'slack') {
    const bindings = [...data.bindings]
    if (source === 'discord')
      bindings.push({
        source,
        workspace: workspaceId,
        name: 'Discord',
        botUser: s.providers.discord!.clientId
      })
    for (const old of await tx.query('SELECT * FROM cn_installs WHERE lid=?', [lid]))
      if (!bindings.some((item) => item.workspace === old.workspace))
        await clearInstall(tx, old.iid)
    for (const binding of bindings) await saveBinding(s, tx, lid, binding)
  }
  await audit(tx, p.uid, 'link_' + source, lid)
}
export async function clearInstall(tx: DB, iid: unknown, remove = true) {
  for (const row of await tx.query(
    "SELECT DISTINCT host FROM cn_deliveries WHERE topic=? AND state IN ('queued','received')",
    ['install:' + iid]
  ))
    await cancelTopic(tx, String(row.host), 'install:' + iid)
  for (const table of ['cn_threads', 'cn_access', 'cn_outbox', ...(remove ? ['cn_installs'] : [])])
    await tx.query(`DELETE FROM ${table} WHERE iid=?`, [iid])
}
export async function unlink(tx: DB, row: SqlRow) {
  for (const item of await tx.query('SELECT iid FROM cn_installs WHERE lid=?', [row.lid]))
    await clearInstall(tx, item.iid)
  await tx.query('DELETE FROM cn_links WHERE lid=?', [row.lid])
  await audit(tx, row.uid, 'unlink_' + row.source, row.lid)
}
export async function retireLinks(tx: DB, uid: unknown, oid?: unknown) {
  for (const row of await tx.query(
    'SELECT * FROM cn_links WHERE uid=?' + (oid ? ' AND oid=?' : ''),
    oid ? [uid, oid] : [uid]
  ))
    await unlink(tx, row)
}
export async function retireDestinations(tx: DB, host: unknown) {
  for (const table of [
    'cn_trips',
    'cn_threads',
    'cn_outbox',
    'cn_legacy_posts',
    'cn_access',
    'cn_avatars'
  ])
    await tx.query(`DELETE FROM ${table} WHERE host=?`, [host])
  await tx.query('UPDATE cn_installs SET bot=NULL,host=NULL WHERE host=?', [host])
}
export async function sweepPlatforms(tx: DB, now: number) {
  for (const table of ['cn_trips', 'cn_access'])
    await tx.query(`DELETE FROM ${table} WHERE expires<=?`, [now])
  await tx.query('DELETE FROM cn_events WHERE created<?', [now - 30 * day])
  await tx.query('DELETE FROM cn_threads WHERE updated<?', [now - 30 * day])
  await tx.query('DELETE FROM cn_outbox WHERE created<?', [now - 30 * day])
  await tx.query('DELETE FROM cn_bot_posts WHERE created<?', [now - 30 * day])
  await tx.query('DELETE FROM cn_legacy_posts WHERE created<?', [now - 30 * day])
}
