import { createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'
import type { Context } from 'hono'
import { audit, digest, id, minute, one, requireThat, type DB, type SqlRow } from '../core.js'

export const connectorIdentitySchema = [
  `CREATE TABLE IF NOT EXISTS cn_sessions(sid TEXT PRIMARY KEY,mid TEXT,signed_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS cn_keys(uid TEXT,mid TEXT,pub TEXT NOT NULL,at_ms BIGINT NOT NULL,PRIMARY KEY(uid,mid))`,
  `CREATE TABLE IF NOT EXISTS cn_nonces(digest TEXT PRIMARY KEY,expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS cn_tokens(digest TEXT PRIMARY KEY,sid TEXT NOT NULL,mid TEXT NOT NULL,oid TEXT NOT NULL,purpose TEXT NOT NULL,expires BIGINT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS cn_session_tokens ON cn_tokens(sid)`,
  `CREATE TABLE IF NOT EXISTS cn_signals(target TEXT PRIMARY KEY,rev BIGINT NOT NULL)`
]
export type Principal = {
  uid: string
  mid: string
  oid: string
  sid: string
  host: string
  account: string
}
export const accountKey = (uid: unknown, oid: unknown) => digest(JSON.stringify([uid, oid ?? '']))
export const hostKey = (uid: unknown, oid: unknown, mid: unknown) =>
  digest(JSON.stringify([uid, oid ?? '', mid]))
export function principal(row: SqlRow): Principal {
  const { uid, mid, oid, sid } = row
  return {
    uid: String(uid),
    mid: String(mid ?? ''),
    oid: String(oid ?? ''),
    sid: String(sid),
    host: hostKey(uid, oid, mid ?? ''),
    account: accountKey(uid, oid)
  }
}
export async function signal(tx: DB, target: string) {
  if (tx.dialect === 'postgres') await tx.query('SELECT pg_notify(?,?)', ['private_wake', target])
  await tx.query(
    'INSERT INTO cn_signals(target,rev) VALUES(?,1) ON CONFLICT(target) DO UPDATE SET rev=cn_signals.rev+1',
    [target]
  )
}
export function bearer(c: Context) {
  const token = /^Bearer ([A-Za-z0-9_-]{16,256})$/.exec(c.req.header('authorization') ?? '')?.[1]
  requireThat(token, 401, 'invalid_token')
  return token
}
export async function identity(tx: DB, hash: string, purpose: 'connector' | 'wake') {
  const now = Date.now()
  const row = await one(
    tx,
    `SELECT s.uid,t.mid,t.oid,s.sid FROM cn_tokens t JOIN sessions s ON s.sid=t.sid JOIN accounts a ON a.uid=s.uid JOIN profiles p ON p.pid=s.pid AND p.uid=a.uid
 WHERE t.digest=? AND t.purpose=? AND a.disabled=0 AND s.until_ms>? AND t.expires>? AND t.oid=COALESCE(p.oid,'') AND (p.oid IS NULL OR EXISTS(SELECT 1 FROM members m WHERE m.uid=a.uid AND m.oid=p.oid))`,
    hash,
    purpose,
    now,
    now
  )
  requireThat(row, 401, 'invalid_token')
  return principal(row)
}
export function connector(tx: DB, c: Context) {
  return identity(tx, digest(bearer(c)), 'connector')
}
async function issue(tx: DB, row: SqlRow, mid: string, purpose: 'wake' | 'connector') {
  const token = id(),
    expiresAt = Date.now() + minute * (purpose === 'wake' ? 15 : 5)
  await tx.query('INSERT INTO cn_tokens(digest,sid,mid,oid,purpose,expires) VALUES(?,?,?,?,?,?)', [
    digest(token),
    row.sid,
    mid,
    row.oid ?? '',
    purpose,
    expiresAt
  ])
  return { token, expiresAt }
}
export const inviteWake = (tx: DB, row: SqlRow) => issue(tx, row, '', 'wake')
const mint = z.object({
  machineId: z.string().regex(/^[\w-]{16,64}$/),
  hostKey: z
    .object({
      publicKey: z.string().regex(/^[\w-]{43}$/),
      signedAt: z.number().int().positive(),
      nonce: z.string().regex(/^[\w-]{22}$/),
      signature: z.string().regex(/^[\w-]{86}$/),
      reset: z.literal(true).optional()
    })
    .strict()
    .optional()
})
export async function registerHost(tx: DB, row: SqlRow, request: unknown) {
  const { machineId: mid, hostKey: proof } = mint.parse(request)
  requireThat(proof, 403, 'host_proof_required')
  const { publicKey, signedAt, nonce, signature, reset } = proof
  const now = Date.now(),
    uid = row.uid
  const login = await one(tx, 'SELECT mid,signed_at FROM cn_sessions WHERE sid=?', row.sid)
  requireThat(!login?.mid || login.mid === mid, 403, 'host_key_mismatch')
  requireThat(Math.abs(signedAt - now) <= minute, 403, 'host_proof_stale')
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' })
  const msg = [
    'orca-connector-host-proof/v1',
    uid,
    mid,
    publicKey,
    String(signedAt),
    nonce,
    reset ? 'reset' : 'mint'
  ].join('\n')
  requireThat(
    verify(null, Buffer.from(msg), key, Buffer.from(signature, 'base64url')),
    403,
    'host_proof_invalid'
  )
  const replay = digest(msg)
  requireThat(
    !(await one(tx, 'SELECT 1 FROM cn_nonces WHERE digest=?', replay)),
    403,
    'host_proof_replayed'
  )
  const old = await one(tx, 'SELECT * FROM cn_keys WHERE uid=? AND mid=?', uid, mid)
  if (!old) {
    const count = await one(tx, 'SELECT count(*) AS total FROM cn_keys WHERE uid=?', uid)
    requireThat(Number(count?.total) < 64, 403, 'host_key_limit')
  } else if (old.pub !== publicKey) {
    requireThat(reset, 403, 'host_key_mismatch')
    requireThat(
      login && Number(login.signed_at) > Math.max(now - 5 * minute, Number(old.at_ms)),
      403,
      'recent_sign_in_required'
    )
    await tx.query(
      'DELETE FROM cn_tokens WHERE mid=? AND sid IN (SELECT sid FROM sessions WHERE uid=?)',
      [mid, uid]
    )
  }
  if (old?.pub !== publicKey) {
    await tx.query(
      'INSERT INTO cn_keys(uid,mid,pub,at_ms) VALUES(?,?,?,?) ON CONFLICT(uid,mid) DO UPDATE SET pub=excluded.pub,at_ms=excluded.at_ms',
      [uid, mid, publicKey, now]
    )
    await audit(tx, uid, old ? 'connector_rekey' : 'connector_register', mid)
  }
  await tx.query('INSERT INTO cn_nonces(digest,expires) VALUES(?,?)', [replay, now + 2 * minute])
  const { token: connectorToken, expiresAt } = await issue(tx, row, mid, 'connector')
  return { connectorToken, expiresAt, wakeToken: await issue(tx, row, mid, 'wake') }
}
