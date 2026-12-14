import { SignJWT, jwtVerify } from 'jose'
import { createPublicKey } from 'node:crypto'
import { z } from 'zod'
import type { Context } from 'hono'
import {
  audit,
  day,
  id,
  locked,
  minute,
  one,
  requireThat,
  type App,
  type DB,
  type Service
} from './core.js'
import { access } from './sessions.js'
import { browser } from './web.js'

export const projectSchema = [
  `CREATE TABLE IF NOT EXISTS project_grants(gid TEXT PRIMARY KEY,oid TEXT NOT NULL,project TEXT NOT NULL,kind TEXT NOT NULL,principal TEXT NOT NULL,uid TEXT NOT NULL,sid TEXT NOT NULL,authorized_by TEXT NOT NULL,expires BIGINT NOT NULL,UNIQUE(oid,project,kind,principal,sid))`,
  `CREATE INDEX IF NOT EXISTS project_session ON project_grants(sid)`,
  `CREATE TABLE IF NOT EXISTS project_targets(gid TEXT PRIMARY KEY REFERENCES project_grants(gid) ON DELETE CASCADE ON UPDATE CASCADE,service TEXT NOT NULL)`
]
const scope = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const request = z.strictObject({
  orgId: scope,
  projectId: scope,
  principalKind: z.enum(['user-workspace', 'bot', 'snapshot-build']),
  principalId: scope,
  serviceId: scope.optional()
})
const path = '/v1/web/project-grants'
const audience = 'sts.amazonaws.com'
const target = (issuer: string, serviceId?: string) =>
  serviceId ? `${issuer}/v1/project/${serviceId}` : audience
function subjectOf({ orgId, projectId, principalKind, principalId }: z.infer<typeof request>) {
  return `org:${orgId}:project:${projectId}:principal:${principalKind}:${principalId}`
}
const liveGrant = `SELECT g.gid,g.expires,t.service FROM project_grants g
  JOIN members m ON m.uid=g.uid AND m.oid=g.oid
  JOIN members o ON o.uid=g.authorized_by AND o.oid=g.oid AND o.role='owner'
  JOIN accounts a ON a.uid=o.uid AND a.disabled=0
  JOIN accounts u ON u.uid=g.uid AND u.disabled=0
  JOIN sessions s ON s.sid=g.sid AND s.uid=g.uid
  JOIN profiles p ON p.pid=s.pid AND p.uid=s.uid AND p.oid=g.oid
  LEFT JOIN project_targets t ON t.gid=g.gid
  WHERE g.oid=? AND g.project=? AND g.kind=? AND g.principal=? AND g.expires>? AND s.until_ms>?`
async function owner(db: DB, c: Context, oid: string) {
  const who = await browser(db, c, true)
  requireThat(
    await one(db, "SELECT 1 FROM members WHERE uid=? AND oid=? AND role='owner'", who.uid, oid),
    403,
    'owner_required'
  )
  return who.uid
}
export function projectRoutes(app: App, s: Service) {
  const issuer = s.origins.projectOidc!
  app.get('/.well-known/openid-configuration', (c) => {
    requireThat(s.projectKeys, 503, 'project_identity_disabled')
    return c.json({
      issuer,
      jwks_uri: issuer + '/jwks',
      response_types_supported: ['id_token'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['ES256'],
      claims_supported: [
        'iss',
        'sub',
        'aud',
        'exp',
        'iat',
        'jti',
        'org_id',
        'project_id',
        'principal_kind',
        'principal_id',
        'grant_id'
      ]
    })
  })
  app.get('/jwks', (c) => {
    requireThat(s.projectKeys, 503, 'project_identity_disabled')
    return c.json(s.projectKeys.jwks)
  })
  app.get(path, async (c) => {
    const oid = scope.parse(c.req.query('orgId'))
    await owner(s.db, c, oid)
    const now = Date.now()
    const devices = await s.db.query(
      `SELECT a.email,s.label,s.sid,s.last_seen FROM sessions s JOIN accounts a ON a.uid=s.uid JOIN profiles p ON p.pid=s.pid JOIN members m ON m.uid=a.uid AND m.oid=p.oid WHERE p.oid=? AND s.until_ms>? AND a.disabled=0 ORDER BY a.email,s.label`,
      [oid, now]
    )
    const grants = await s.db.query(
      `SELECT g.gid,g.project,g.kind,g.principal,g.expires,a.email,s.label,s.sid,t.service FROM project_grants g JOIN accounts a ON g.uid=a.uid JOIN sessions s ON g.sid=s.sid LEFT JOIN project_targets t ON t.gid=g.gid WHERE g.oid=? AND g.expires>? AND s.until_ms>? ORDER BY g.project,g.kind,g.principal`,
      [oid, now, now]
    )
    return c.json({ enabled: !!s.projectKeys, issuer, devices, grants })
  })
  app.post(path, async (c) =>
    locked(s.db, async (tx) => {
      const body = z
        .union([
          request.extend({ sessionId: scope, days: z.number().int().min(1).max(30) }),
          z.strictObject({ orgId: scope, revoke: scope })
        ])
        .parse(await c.req.json())
      const actor = await owner(tx, c, body.orgId)
      if ('revoke' in body) {
        await tx.query('DELETE FROM project_grants WHERE oid=? AND gid=?', [
          body.orgId,
          body.revoke
        ])
        await audit(tx, actor, 'project_revoke', body.revoke)
        return c.json({ ok: true })
      }
      requireThat(s.projectKeys, 503, 'project_identity_disabled')
      const { projectId, orgId, principalId, principalKind, sessionId } = body
      const host = await one(
        tx,
        `SELECT s.uid FROM sessions s JOIN accounts a ON s.uid=a.uid JOIN profiles p ON p.pid=s.pid JOIN members m ON m.uid=s.uid AND m.oid=p.oid WHERE s.sid=? AND p.oid=? AND s.until_ms>? AND a.disabled=0`,
        sessionId,
        orgId,
        Date.now()
      )
      requireThat(host, 403, 'invalid_project_host')
      const gid = id(),
        expires = Date.now() + body.days * day
      await tx.query(
        `INSERT INTO project_grants(gid,oid,project,kind,principal,uid,sid,authorized_by,expires) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(oid,project,kind,principal,sid) DO UPDATE SET gid=excluded.gid,authorized_by=excluded.authorized_by,expires=excluded.expires`,
        [gid, orgId, projectId, principalKind, principalId, host.uid, sessionId, actor, expires]
      )
      await tx.query('DELETE FROM project_targets WHERE gid=?', [gid])
      if (body.serviceId)
        await tx.query('INSERT INTO project_targets(gid,service) VALUES(?,?)', [
          gid,
          body.serviceId
        ])
      await audit(tx, actor, 'project_approve', gid)
      return c.json({ gid, expires })
    })
  )
  // Desktop access tokens never leave the pinned login origin. Public discovery uses a separate host.
  app.post('/v1/desktop/project/identity', async (c) =>
    locked(s.db, async (tx) => {
      const { projectKeys: keys } = s
      requireThat(keys, 503, 'project_identity_disabled')
      const actor = await access(tx, c),
        now = Date.now()
      const input = request.parse(await c.req.json())
      const { orgId, projectId, principalKind, principalId, serviceId } = input
      requireThat(orgId === actor.oid, 403, 'project_not_authorized')
      const binding = await one(
        tx,
        `${liveGrant} AND g.sid=? AND g.uid=?`,
        orgId,
        projectId,
        principalKind,
        principalId,
        now + minute,
        now,
        actor.sid,
        actor.uid
      )
      requireThat(binding && binding.service === (serviceId ?? null), 403, 'project_not_authorized')
      const issued = Math.floor(now / 1000),
        expiry = Math.floor(
          Math.min(
            now + 5 * minute,
            Number(binding.expires),
            Number(actor.until_ms),
            Number(actor.expires)
          ) / 1000
        )
      requireThat(expiry > issued, 401, 'refresh_required')
      const jwt = await new SignJWT({
        ...(serviceId ? { grant_id: binding.gid } : {}),
        org_id: orgId,
        project_id: projectId,
        principal_kind: principalKind,
        principal_id: principalId
      })
        .setProtectedHeader({ typ: 'JWT', alg: 'ES256', kid: keys.kid })
        .setIssuer(issuer)
        .setSubject(subjectOf(input))
        .setAudience(target(issuer, serviceId))
        .setJti(id())
        .setIssuedAt(issued)
        .setExpirationTime(expiry)
        .sign(keys.privateKey)
      await audit(tx, actor.uid, 'project_identity', binding.gid)
      return c.json({ id_token: jwt, expires_at: expiry * 1000 })
    })
  )
  app.post('/v1/project/verify', async (c) => {
    const keys = s.projectKeys
    requireThat(keys, 503, 'project_identity_disabled')
    const input = request.extend({ serviceId: scope }).parse(await c.req.json())
    const { orgId, projectId, principalKind, principalId, serviceId } = input
    const token = /^Bearer ([\w.-]{1,4096})$/.exec(c.req.header('authorization') ?? '')?.[1]
    requireThat(token, 401, 'invalid_project_identity')
    const aud = target(issuer, serviceId)
    const verified = await jwtVerify(token, createPublicKey(keys.privateKey), {
      issuer,
      audience: aud,
      subject: subjectOf(input),
      algorithms: ['ES256'],
      typ: 'JWT',
      maxTokenAge: 300,
      requiredClaims: ['exp', 'iat', 'jti', 'grant_id']
    }).catch(() => null)
    requireThat(
      verified && verified.protectedHeader.kid === keys.kid,
      401,
      'invalid_project_identity'
    )
    const { payload } = verified
    requireThat(
      payload.aud === aud &&
        payload.org_id === orgId &&
        payload.project_id === projectId &&
        payload.principal_kind === principalKind &&
        payload.principal_id === principalId &&
        typeof payload.exp === 'number' &&
        typeof payload.iat === 'number' &&
        payload.exp - payload.iat <= 300 &&
        typeof payload.grant_id === 'string',
      401,
      'invalid_project_identity'
    )
    const now = Date.now()
    const grant = await one(
      s.db,
      `${liveGrant} AND g.gid=? AND t.service=?`,
      orgId,
      projectId,
      principalKind,
      principalId,
      now,
      now,
      payload.grant_id,
      serviceId
    )
    requireThat(grant && payload.exp * 1000 > Date.now(), 403, 'project_not_authorized')
    return c.json({
      active: true,
      issuer,
      subject: payload.sub,
      audience: aud,
      expiresAt: payload.exp * 1000
    })
  })
}
