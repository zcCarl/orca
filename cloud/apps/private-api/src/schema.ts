import { distributionSchema } from './distribution.js'
import { projectSchema } from './projects.js'
import { deletionSchema, deleteFrozenAccounts } from './deletion.js'
import { supportSchema } from './support.js'
import type { DB } from './core.js'

import { connectorSchema, sweepConnector } from './connector/lifecycle.js'
import { sharingSchema } from './sharing/storage.js'
export const schema = [
  `CREATE TABLE IF NOT EXISTS plugin_policy (oid TEXT PRIMARY KEY, curated INTEGER NOT NULL, community INTEGER NOT NULL, member_sources INTEGER NOT NULL)`,
  ...distributionSchema,
  ...projectSchema,
  ...deletionSchema,
  ...supportSchema,
  ...sharingSchema,
  ...connectorSchema,
  `CREATE TABLE IF NOT EXISTS sso_requests (digest TEXT PRIMARY KEY,payload TEXT NOT NULL,expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sso_bindings (uid TEXT NOT NULL,oid TEXT NOT NULL,issuer TEXT NOT NULL,subject TEXT NOT NULL,PRIMARY KEY(issuer,subject),UNIQUE(uid,oid))`,
  `CREATE TABLE IF NOT EXISTS enrollments (digest TEXT PRIMARY KEY,secret TEXT NOT NULL,expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reports (oid TEXT NOT NULL,sid TEXT NOT NULL,report TEXT NOT NULL,at_ms BIGINT NOT NULL,PRIMARY KEY(oid,sid))`,
  `CREATE TABLE IF NOT EXISTS instance_config (slot INTEGER PRIMARY KEY, identity TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS accounts (uid TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, admin INTEGER NOT NULL, mfa TEXT, otp_step BIGINT DEFAULT 0, disabled INTEGER DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS lark_allowlist (uid TEXT PRIMARY KEY REFERENCES accounts(uid) ON DELETE CASCADE)`,
  `CREATE TABLE IF NOT EXISTS teams (oid TEXT PRIMARY KEY, name TEXT NOT NULL, relay INTEGER NOT NULL DEFAULT 1, report INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS members (oid TEXT NOT NULL, uid TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (oid,uid))`,
  `CREATE TABLE IF NOT EXISTS invites (digest TEXT PRIMARY KEY, kind TEXT NOT NULL, email TEXT NOT NULL, oid TEXT, role TEXT, created BIGINT NOT NULL, expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS web_sessions (digest TEXT PRIMARY KEY, uid TEXT NOT NULL, expires BIGINT NOT NULL, verified BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS requests (rid TEXT PRIMARY KEY, code_hash TEXT UNIQUE, claim_hash TEXT, display_code TEXT UNIQUE NOT NULL, params TEXT NOT NULL, state TEXT NOT NULL, uid TEXT, next_poll BIGINT, result TEXT, expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS profiles (pid TEXT PRIMARY KEY, uid TEXT NOT NULL, name TEXT, local_id TEXT NOT NULL, oid TEXT, UNIQUE(uid,local_id))`,
  `CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, uid TEXT NOT NULL, pid TEXT NOT NULL, access_hash TEXT UNIQUE NOT NULL, refresh_hash TEXT UNIQUE NOT NULL, expires BIGINT NOT NULL, until_ms BIGINT NOT NULL, label TEXT NOT NULL, last_seen BIGINT NOT NULL, report TEXT)`,
  `CREATE TABLE IF NOT EXISTS rotations (digest TEXT PRIMARY KEY, sid TEXT NOT NULL, successor TEXT, until_ms BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS tickets (digest TEXT PRIMARY KEY, sid TEXT NOT NULL, expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS hosts (hid TEXT NOT NULL, sid TEXT NOT NULL, key_hash TEXT NOT NULL, issued BIGINT NOT NULL, PRIMARY KEY(hid,sid))`,
  `CREATE TABLE IF NOT EXISTS grants (gid TEXT PRIMARY KEY, sid TEXT NOT NULL, hid TEXT NOT NULL, expires BIGINT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS grants_session ON grants(sid)`,
  `CREATE TABLE IF NOT EXISTS audit (actor TEXT NOT NULL, action TEXT NOT NULL, subject TEXT NOT NULL, at_ms BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS mail_queue (mid TEXT PRIMARY KEY, payload TEXT NOT NULL, available BIGINT NOT NULL, expires BIGINT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)`
]
export async function cleanup(db: DB) {
  const now = Date.now()
  await deleteFrozenAccounts(db)
  await sweepConnector(db, now)
  for (const table of [
    'project_grants',
    'support_cases',
    'diagnostic_permits',
    'usage_rollups',
    'downloads',
    'uploads',
    'receipts',
    'sso_requests',
    'enrollments',
    'grants',
    'tickets',
    'requests',
    'invites',
    'web_sessions',
    'mail_queue'
  ]) {
    await db.query(`DELETE FROM ${table} WHERE expires <= ?`, [now])
  }
  await db.query(
    'UPDATE rotations SET successor=NULL WHERE until_ms <= ? AND successor IS NOT NULL',
    [now]
  )
  await db.query('DELETE FROM sessions WHERE until_ms <= ?', [now])
  for (const table of ['project_grants', 'rotations', 'hosts', 'tickets', 'grants', 'reports'])
    await db.query(
      `DELETE FROM ${table} WHERE NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.sid=${table}.sid)`
    )
}
