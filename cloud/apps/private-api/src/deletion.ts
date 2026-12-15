import { audit, minute, one, requireThat, type DB, type SqlRow } from './core.js'
import { purgeShares } from './sharing/storage.js'

export const deletionSchema = [
  `CREATE TABLE IF NOT EXISTS deletion_jobs(uid TEXT PRIMARY KEY,requested BIGINT NOT NULL)`
]
export async function freezeAccount(tx: DB, session: SqlRow) {
  const uid = session.uid,
    now = Date.now()
  const login = await one(tx, 'SELECT signed_at FROM cn_sessions WHERE sid=?', session.sid)
  requireThat(login && Number(login.signed_at) > now - 15 * minute, 403, 'recent_sign_in_required')
  await tx.query('INSERT INTO deletion_jobs(uid,requested) VALUES(?,?)', [uid, now])
  await tx.query('UPDATE accounts SET disabled=1 WHERE uid=? AND admin=0', [uid])
  await tx.query('DELETE FROM lark_allowlist WHERE uid=?', [uid])
  await tx.query('DELETE FROM invites WHERE email=?', [session.email])
  await audit(tx, uid, 'deletion_requested', uid)
}
export async function deleteFrozenAccounts(tx: DB) {
  const jobs = await tx.query(
    `SELECT j.uid,a.email FROM deletion_jobs j JOIN accounts a ON j.uid=a.uid WHERE a.admin=0 AND a.disabled=1 AND NOT EXISTS(SELECT 1 FROM members m WHERE m.uid=j.uid) ORDER BY j.requested LIMIT 8`
  )
  for (const { uid, email } of jobs) {
    await purgeShares(tx, uid)
    for (const table of ['sso_bindings', 'profiles'])
      await tx.query(`DELETE FROM ${table} WHERE uid=?`, [uid])
    await tx.query('DELETE FROM invites WHERE email=?', [email])
    await tx.query('DELETE FROM accounts WHERE uid=?', [uid])
    await tx.query('DELETE FROM deletion_jobs WHERE uid=?', [uid])
    await audit(tx, uid, 'deleted', uid)
  }
}
