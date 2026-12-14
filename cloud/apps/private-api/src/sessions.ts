import { inviteWake, registerHost } from './connector/identity.js'
import { retireConnector, suspendConnector } from './connector/lifecycle.js'
import { freezeAccount } from './deletion.js'
import { SignJWT } from 'jose'
import { z } from 'zod'
import type { Context } from 'hono'
import {
  audit,
  day,
  digest,
  email,
  equal,
  id,
  locked,
  minute,
  one,
  open,
  requireThat,
  seal,
  text,
  type DB,
  type Service,
  type SqlRow,
  type App
} from './core.js'

const path = '/v1/desktop/auth/'
const live = `SELECT s.*,a.email,a.admin,p.oid FROM sessions s JOIN accounts a ON s.uid=a.uid JOIN profiles p ON s.pid=p.pid AND s.uid=p.uid WHERE a.disabled=0 AND s.until_ms>?`
export async function access(tx: DB, c: Context) {
  const token = /^Bearer ([\w-]+)$/.exec(c.req.header('authorization') ?? '')?.[1]
  const session =
    token &&
    (await one(
      tx,
      `${live} AND s.access_hash=? AND s.expires>?`,
      Date.now(),
      digest(token),
      Date.now()
    ))
  requireThat(session, 401, 'invalid_token')
  return session
}
export async function orgs(tx: DB, uid: unknown) {
  const rows = await tx.query(
    'SELECT t.*,m.role,p.curated,p.community,p.member_sources FROM members m JOIN teams t ON t.oid=m.oid LEFT JOIN plugin_policy p ON p.oid=t.oid WHERE m.uid=? ORDER BY t.oid',
    [uid]
  )
  return rows.map((r) => ({
    orgId: String(r.oid),
    name: r.name,
    role: r.role,
    relay: r.relay === 1,
    report: r.report === 1,
    plugins: {
      curated: r.curated !== 0,
      community: r.community !== 0,
      memberSources: r.member_sources !== 0
    }
  }))
}
async function summary(s: Service, tx: DB, session: SqlRow) {
  const teams = await orgs(tx, session.uid)
  const org = teams.find((o) => o.orgId === session.oid)
  requireThat(!session.oid || org, 403, 'not_a_member')
  const relay = teams.every((o) => o.relay)
  const reportingOrgIds = teams.filter((o) => o.report).map((o) => o.orgId)
  return {
    cloud: {
      cloudProfileId: session.pid,
      userId: session.uid,
      email: session.email,
      activeOrgId: org?.orgId,
      activeOrgName: org?.name
    },
    organizations: teams.map(({ orgId, name, role }) => ({ orgId, name, role })),
    capabilities: {
      refreshedAt: Date.now(),
      consoleOrigin: s.issuer,
      flags: {
        billing: true,
        'account.selfDelete': !session.admin,
        'relay.use': relay,
        'relay.oneLink': relay,
        team_settings: teams.length > 0,
        'desktop.deviceReporting': reportingOrgIds.length > 0,
        'connector.hostKey': true,
        'bots.teamSharing': !!org,
        'bots.larkConnector': !!(await one(
          tx,
          'SELECT uid FROM lark_allowlist WHERE uid=?',
          session.uid
        )),
        'artifacts.share': true,
        'plugins.official': teams.every((o) => o.plugins.curated),
        'plugins.community': teams.every((o) => o.plugins.community),
        'plugins.memberSources': teams.every((o) => o.plugins.memberSources)
      },
      teamPolicy: teams.length
        ? {
            orgIds: teams.map((o) => o.orgId),
            reportingOrgIds,
            disableTelemetry: process.env.PRIVATE_USAGE_ENABLED !== 'true'
          }
        : undefined
    }
  }
}
function credentials() {
  const accessToken = id(),
    refreshToken = id(),
    expiresAt = Date.now() + 15 * minute
  return {
    payload: { accessToken, refreshToken, expiresAt },
    columns: [digest(accessToken), digest(refreshToken), expiresAt, Date.now() + 30 * day]
  }
}
export async function createSession(
  s: Service,
  tx: DB,
  uid: unknown,
  localId: string,
  label: string,
  oid?: string,
  name?: string,
  signIn?: { machineId?: string }
) {
  const teams = await orgs(tx, uid)
  requireThat(!oid || teams.some((t) => t.orgId === oid), 403, 'not_a_member')
  await tx.query(
    'INSERT INTO profiles(pid,uid,local_id,name,oid) VALUES(?,?,?,?,?) ON CONFLICT(uid,local_id) DO NOTHING',
    [id(), uid, localId, name ?? null, oid ?? teams[0]?.orgId ?? null]
  )
  const profile = await one(tx, 'SELECT pid FROM profiles WHERE uid=? AND local_id=?', uid, localId)
  const sid = id(),
    keys = credentials()
  await tx.query(
    'INSERT INTO sessions(sid,uid,pid,access_hash,refresh_hash,expires,until_ms,label,last_seen) VALUES(?,?,?,?,?,?,?,?,?)',
    [sid, uid, profile!.pid, ...keys.columns, label, Date.now()]
  )
  const session = await one(tx, `${live} AND s.sid=?`, Date.now(), sid)
  requireThat(session, 403, 'account_disabled')
  await tx.query('INSERT INTO cn_sessions(sid,mid,signed_at) VALUES(?,?,?)', [
    sid,
    signIn?.machineId ?? null,
    signIn ? Date.now() : 0
  ])
  await audit(tx, uid, 'sign_in', sid)
  return {
    ...keys.payload,
    ...(await summary(s, tx, session)),
    wakeToken: await inviteWake(tx, session)
  }
}
export async function revoke(tx: DB, uid: unknown, sid?: unknown) {
  if (sid) await suspendConnector(tx, uid, sid)
  else await retireConnector(tx, uid)
  const filter = sid ? 'uid=? AND sid=?' : 'uid=?'
  const args = sid ? [uid, sid] : [uid]
  for (const table of ['project_grants', 'grants', 'hosts', 'tickets', 'rotations', 'reports']) {
    await tx.query(
      `DELETE FROM ${table} WHERE sid IN (SELECT sid FROM sessions WHERE ${filter})`,
      args
    )
  }
  await tx.query(`DELETE FROM sessions WHERE ${filter}`, args)
  if (!sid) {
    await tx.query('DELETE FROM web_sessions WHERE uid=?', [uid])
    await tx.query('DELETE FROM requests WHERE uid=?', [uid])
  }
  await audit(tx, uid, 'revoked', sid ?? 'all')
}
async function rotate(s: Service, old: string) {
  const key = digest(old)
  const result = await locked(s.db, async (tx) => {
    const row = await one(tx, `${live} AND s.refresh_hash=?`, Date.now(), key)
    if (!row) {
      const spent = await one(tx, 'SELECT * FROM rotations WHERE digest=?', key)
      if (!spent) return null
      const current = await one(tx, `${live} AND s.sid=?`, Date.now(), spent.sid)
      if (!current) return null
      if (!spent.successor || Number(spent.until_ms) <= Date.now()) {
        await revoke(tx, current.uid, current.sid)
        return null
      }
      const successor = JSON.parse(open(s, key, spent.successor))
      requireThat(
        digest(successor.refreshToken) === current.refresh_hash,
        409,
        'refresh_superseded'
      )
      return {
        ...successor,
        ...(await summary(s, tx, current)),
        wakeToken: await inviteWake(tx, current)
      }
    }
    const keys = credentials()
    await tx.query(
      'UPDATE sessions SET access_hash=?,refresh_hash=?,expires=?,until_ms=?,last_seen=? WHERE sid=?',
      [...keys.columns, Date.now(), row.sid]
    )
    await tx.query('INSERT INTO rotations(digest,sid,successor,until_ms) VALUES(?,?,?,?)', [
      key,
      row.sid,
      seal(s, key, JSON.stringify(keys.payload)),
      Date.now() + minute
    ])
    return { ...keys.payload, ...(await summary(s, tx, row)), wakeToken: await inviteWake(tx, row) }
  })
  requireThat(result, 401, 'invalid_refresh_token')
  return result
}
async function mintRelay(s: Service, tx: DB, session: SqlRow, body: unknown) {
  const { relayHostId, hostPublicKeyB64 } = z
    .object({ relayHostId: text, hostPublicKeyB64: text })
    .parse(body)
  const publicKey = Buffer.from(hostPublicKeyB64, 'base64')
  const hash = digest(publicKey)
  requireThat(
    publicKey.length === 32 && hash.slice(0, 16) === relayHostId,
    400,
    'host_identity_mismatch'
  )
  requireThat(
    (await summary(s, tx, session)).capabilities.flags['relay.use'],
    403,
    'relay_disabled'
  )
  const existing = await one(
    tx,
    'SELECT * FROM hosts WHERE hid=? AND sid=?',
    relayHostId,
    session.sid
  )
  requireThat(!existing || existing.key_hash === hash, 403, 'host_key_mismatch')
  const expiresAt = Date.now() + 5 * minute,
    gid = id()
  await tx.query(
    'INSERT INTO hosts(hid,sid,key_hash,issued) VALUES(?,?,?,?) ON CONFLICT(hid,sid) DO UPDATE SET issued=excluded.issued',
    [relayHostId, session.sid, hash, Date.now()]
  )
  await tx.query('INSERT INTO grants(gid,sid,hid,expires) VALUES(?,?,?,?)', [
    gid,
    session.sid,
    relayHostId,
    expiresAt
  ])
  const relayToken = await new SignJWT({
    prof: session.pid,
    org: session.oid ?? undefined,
    relayHostId,
    purpose: 'host-control'
  })
    .setProtectedHeader({ alg: 'ES256', kid: s.keys.kid })
    .setJti(gid)
    .setIssuer(s.issuer)
    .setAudience('orca-relay')
    .setSubject(String(session.uid))
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt / 1000))
    .sign(s.keys.privateKey)
  return { relayToken, expiresAt }
}
export async function validGrants(db: DB, ids: string[]) {
  if (!ids.length) return []
  const rows = await db.query(
    `SELECT g.gid FROM grants g JOIN sessions s ON g.sid=s.sid JOIN accounts a ON s.uid=a.uid WHERE a.disabled=0 AND g.expires>? AND s.until_ms>? AND g.gid IN (${ids.map(() => '?').join(',')})`,
    [Date.now(), Date.now(), ...ids]
  )
  return rows.map((r) => String(r.gid))
}
function prove(session: SqlRow, token: unknown) {
  requireThat(
    equal(String(session.refresh_hash), digest(text.parse(token))),
    401,
    'invalid_refresh_token'
  )
}
export function sessionRoutes(app: App, s: Service) {
  app.post(path + 'refresh', async (c) =>
    c.json(await rotate(s, text.parse((await c.req.json()).refreshToken)))
  )
  app.post(path + 'logout', async (c) =>
    locked(s.db, async (tx) => {
      const session = await access(tx, c)
      prove(session, (await c.req.json()).refreshToken)
      await revoke(tx, session.uid, session.sid)
      return c.json({ ok: true })
    })
  )
  app.post(path + 'profile', async (c) =>
    locked(s.db, async (tx) => {
      const session = await access(tx, c)
      const body = z
        .object({ refreshToken: text, orgId: text.optional(), name: text.optional() })
        .parse(await c.req.json())
      prove(session, body.refreshToken)
      return c.json(
        await createSession(s, tx, session.uid, id(), String(session.label), body.orgId, body.name)
      )
    })
  )
  app.post(path + 'org', async (c) =>
    locked(s.db, async (tx) => {
      const session = await access(tx, c)
      const oid = text.parse((await c.req.json()).orgId)
      const response = await summary(s, tx, { ...session, oid })
      if (session.oid !== oid) {
        for (const other of await tx.query('SELECT sid FROM sessions WHERE pid=?', [session.pid]))
          await suspendConnector(tx, session.uid, other.sid)
        await tx.query(
          'DELETE FROM project_grants WHERE sid IN (SELECT sid FROM sessions WHERE pid=?)',
          [session.pid]
        )
        await tx.query('UPDATE profiles SET oid=? WHERE pid=?', [oid, session.pid])
        await tx.query('DELETE FROM grants WHERE sid IN (SELECT sid FROM sessions WHERE pid=?)', [
          session.pid
        ])
      }
      return c.json(response)
    })
  )
  app.post(path + 'capabilities', async (c) =>
    locked(s.db, async (tx) => {
      const session = await access(tx, c),
        result = await summary(s, tx, session)
      const report = c.req.header('x-orca-client')
      if (report)
        for (const org of result.capabilities.teamPolicy?.reportingOrgIds ?? [])
          await tx.query(
            'INSERT INTO reports(oid,sid,report,at_ms) VALUES(?,?,?,?) ON CONFLICT(oid,sid) DO UPDATE SET report=excluded.report,at_ms=excluded.at_ms',
            [org, session.sid, report.slice(0, 1024), Date.now()]
          )
      return c.json(result)
    })
  )
  app.post(path + 'relay-token', async (c) =>
    locked(s.db, async (tx) =>
      c.json(await mintRelay(s, tx, await access(tx, c), await c.req.json()))
    )
  )
  app.post(path + 'connector-token', async (c) =>
    locked(s.db, async (tx) =>
      c.json(await registerHost(tx, await access(tx, c), await c.req.json()))
    )
  )
  app.post('/v1/desktop/console/ticket', async (c) =>
    locked(s.db, async (tx) => {
      const session = await access(tx, c),
        token = id(),
        expiresAt = Date.now() + minute
      await tx.query('INSERT INTO tickets(digest,sid,expires) VALUES(?,?,?)', [
        digest(token),
        session.sid,
        expiresAt
      ])
      return c.json({ url: `${s.issuer}/console/ticket?t=${token}`, expiresAt })
    })
  )
  app.on(['GET', 'POST'], '/v1/desktop/account/deletion', async (c) =>
    locked(s.db, async (tx) => {
      const session = await access(tx, c)
      const teams = (await orgs(tx, session.uid)).map(({ name, role }) => ({
        name,
        role: role === 'owner' ? 'owner' : 'member'
      }))
      const blockerReason = teams.length ? 'team' : session.admin ? 'catch_all' : null
      if (c.req.method === 'GET')
        return c.json({ email: session.email, blocked: !!blockerReason, blockerReason, teams })
      const body = await c.req.json()
      prove(session, body.refreshToken)
      requireThat(email.parse(body.email) === session.email, 400, 'email_mismatch')
      if (blockerReason) return c.json({ error: 'account_deletion_blocked', blockerReason }, 409)
      await freezeAccount(tx, session)
      await revoke(tx, session.uid)
      return c.json({ status: 'deleting' })
    })
  )
}
