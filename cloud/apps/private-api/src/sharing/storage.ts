import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { mkdir, writeFile, link, unlink, readFile, stat, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { z } from 'zod'
import { day, id, minute, one, requireThat, type DB, type Service } from '../core.js'

export const sharingSchema = [
  `CREATE TABLE IF NOT EXISTS artifacts(slug TEXT PRIMARY KEY, uid TEXT NOT NULL,pid TEXT NOT NULL,org TEXT NOT NULL,title TEXT,filename TEXT NOT NULL,mime TEXT NOT NULL,bytes BIGINT NOT NULL,hash TEXT NOT NULL,edit TEXT NOT NULL,created BIGINT NOT NULL,updated BIGINT NOT NULL,expires BIGINT NOT NULL,deleted BIGINT)`,
  `CREATE TABLE IF NOT EXISTS receipts(ref TEXT PRIMARY KEY,uid TEXT NOT NULL,input TEXT NOT NULL,result TEXT NOT NULL,expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS uploads(upload TEXT PRIMARY KEY,uid TEXT NOT NULL,pid TEXT NOT NULL,org TEXT NOT NULL,hash TEXT NOT NULL,bytes BIGINT NOT NULL,policy TEXT NOT NULL,uploaded INTEGER DEFAULT 0,expires BIGINT NOT NULL,finalized TEXT,UNIQUE(uid,pid,org,hash))`,
  `CREATE TABLE IF NOT EXISTS packages(package TEXT PRIMARY KEY,uid TEXT NOT NULL,pid TEXT NOT NULL,org TEXT NOT NULL,kind TEXT NOT NULL,name TEXT NOT NULL,current_version TEXT NOT NULL,created BIGINT NOT NULL,UNIQUE(uid,pid,org,kind,name))`,
  `CREATE TABLE IF NOT EXISTS versions(package TEXT NOT NULL,version TEXT NOT NULL,hash TEXT NOT NULL,bytes BIGINT NOT NULL,metadata TEXT NOT NULL,created BIGINT NOT NULL,PRIMARY KEY(package,version))`,
  `CREATE TABLE IF NOT EXISTS shares(link TEXT PRIMARY KEY,package TEXT NOT NULL,pin TEXT,canonical INTEGER NOT NULL,audience TEXT NOT NULL,created BIGINT NOT NULL,updated BIGINT NOT NULL,expires BIGINT NOT NULL,revoked BIGINT)`,
  `CREATE TABLE IF NOT EXISTS downloads(digest TEXT PRIMARY KEY,package TEXT NOT NULL,version TEXT NOT NULL,link TEXT,sid TEXT,expires BIGINT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS shares_package ON shares(package)`,
  `CREATE INDEX IF NOT EXISTS artifact_owner ON artifacts(uid,pid,org)`,
  `CREATE INDEX IF NOT EXISTS downloads_expiry ON downloads(expires)`
]
export const iso = (value: unknown) => new Date(Number(value)).toISOString()
export const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
export const ident = z.string().regex(/^[\w-]{1,128}$/)
export const key = z.string().min(1).max(256)
export const mb = 1024 * 1024
const hex = z.string().regex(/^[a-f0-9]{64}$/)
export type Metadata = {
  kind: 'bot' | 'skill'
  name: string
  packageDigest: string
  manifest: { packageId: string; versionId: string; description: string; displayName?: string }
}
export const codec = createRequire(import.meta.url)('../../bundled/codec.cjs') as {
  markdown: (input: string) => string
  inspectPackage: (file: string, hash: string) => Promise<Metadata>
}
export const objectPath = (s: Service, hash: unknown) => join(s.storage, hex.parse(hash))
export async function store(s: Service, bytes: Buffer) {
  const hash = sha(bytes),
    file = objectPath(s, hash),
    tmp = join(s.storage, '.tmp-' + id())
  await mkdir(s.storage, { recursive: true, mode: 0o700 })
  await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600, flush: true })
  try {
    await link(tmp, file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || sha(await readFile(file)) !== hash)
      throw error
  } finally {
    await unlink(tmp)
  }
  return hash
}
export async function read(s: Service, hash: unknown) {
  const bytes = await readFile(objectPath(s, hash))
  requireThat(sha(bytes) === hash, 503, 'storage_integrity_error')
  return bytes
}
export async function quota(tx: DB, uid: unknown, additional: number) {
  const data = await one(
    tx,
    `SELECT (SELECT COALESCE(SUM(bytes),0) FROM artifacts WHERE uid=? AND deleted IS NULL AND expires>?) + (SELECT COALESCE(SUM(bytes),0) FROM versions v JOIN packages p ON p.package=v.package WHERE p.uid=?) + (SELECT COALESCE(SUM(bytes),0) FROM uploads WHERE uid=? AND finalized IS NULL AND expires>?) AS total`,
    uid,
    Date.now(),
    uid,
    uid,
    Date.now()
  )
  const used = Number(data?.total),
    limit = Number(process.env.PRIVATE_STORAGE_MB ?? 1024) * mb
  requireThat(used + additional <= limit, 403, 'skill_package_storage_quota_exceeded')
  return { used, limit }
}
export async function rate(tx: DB, uid: unknown) {
  const row = await one(
    tx,
    "SELECT COUNT(*) AS n FROM audit WHERE actor=? AND at_ms>? AND action IN ('artifact_create','artifact_update','package_upload','share_created')",
    uid,
    Date.now() - minute
  )
  requireThat(Number(row?.n) < 30, 429, 'artifact_rate_limited')
}
export async function removePackage(tx: DB, pkg: unknown) {
  for (const table of ['downloads', 'shares', 'versions', 'packages'])
    await tx.query(`DELETE FROM ${table} WHERE package=?`, [pkg])
  await tx.query('DELETE FROM uploads WHERE finalized=?', [pkg])
}
export async function revokeOrgShares(tx: DB, uid: unknown, org: string) {
  const packages = 'SELECT package FROM packages WHERE uid=? AND org=?'
  await tx.query(`DELETE FROM downloads WHERE package IN (${packages})`, [uid, org])
  await tx.query(`UPDATE shares SET revoked=? WHERE revoked IS NULL AND package IN (${packages})`, [
    Date.now(),
    uid,
    org
  ])
  await tx.query('UPDATE artifacts SET deleted=? WHERE deleted IS NULL AND uid=? AND org=?', [
    Date.now(),
    uid,
    org
  ])
  await tx.query('DELETE FROM uploads WHERE uid=? AND org=?', [uid, org])
}
export async function purgeShares(tx: DB, uid: unknown, org?: string) {
  const filter = org ? 'uid=? AND org=?' : 'uid=?',
    params = org ? [uid, org] : [uid]
  for (const row of await tx.query('SELECT package FROM packages WHERE ' + filter, params))
    await removePackage(tx, row.package)
  for (const table of ['artifacts', 'uploads'])
    await tx.query(`DELETE FROM ${table} WHERE ${filter}`, params)
  await tx.query('DELETE FROM receipts WHERE uid=?', [uid])
}
export async function collectStorage(s: Service) {
  const files = await readdir(s.storage).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  for (const file of files) {
    if (!hex.safeParse(file).success && !/^\.tmp-[\w-]{32}$/.test(file)) continue
    const path = join(s.storage, file)
    if ((await stat(path)).mtimeMs > Date.now() - day) continue
    await s.db.transaction(async (tx) => {
      await tx.lockQuotaScope('private:identity')
      const referenced = await one(
        tx,
        'SELECT hash FROM artifacts WHERE hash=? AND deleted IS NULL AND expires>? UNION ALL SELECT hash FROM versions WHERE hash=? UNION ALL SELECT hash FROM uploads WHERE hash=? AND expires>? LIMIT 1',
        file,
        Date.now(),
        file,
        file,
        Date.now()
      )
      if (!referenced) await unlink(path)
    })
  }
}
