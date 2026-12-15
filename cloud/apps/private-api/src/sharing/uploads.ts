import { z } from 'zod'
import { access } from '../sessions.js'
import {
  audit,
  digest,
  equal,
  id,
  locked,
  minute,
  one,
  open,
  requireThat,
  seal,
  type App,
  type DB,
  type Service,
  type SqlRow
} from '../core.js'
import { codec, ident, iso, key, mb, objectPath, quota, rate, sha, store } from './storage.js'

const base = '/v1/skill-packages'
const request = z.object({
  expectedArchiveSha256: z.string().regex(/^[0-9a-f]{64}$/),
  expectedCompressedBytes: z
    .number()
    .int()
    .min(1)
    .max(40 * mb)
})
const owner = 'uid=? AND pid=? AND org=?'
const scope = (a: SqlRow) => [a.uid, a.pid, a.oid ?? '']
export async function owned(tx: DB, actor: SqlRow, packageId: string, kind?: string) {
  const row = await one(
    tx,
    `SELECT * FROM packages WHERE package=? AND ${owner}`,
    packageId,
    ...scope(actor)
  )
  requireThat(row && (!kind || row.kind === kind), 404, 'package_not_found')
  return row
}
export async function version(tx: DB, pkg: SqlRow, vid: unknown) {
  const row = await one(
    tx,
    'SELECT metadata FROM versions WHERE package=? AND version=?',
    pkg.package,
    vid
  )
  requireThat(row, 404, 'version_not_found')
  return JSON.parse(String(row.metadata))
}
function details(s: Service, row: SqlRow) {
  const upload = String(row.upload),
    proof = open(s, upload, row.policy)
  return {
    upload: {
      id: upload,
      policy: {
        url: `${s.origins.share}${base}/transfer/${upload}`,
        fields: { proof },
        expiresAt: iso(row.expires)
      }
    }
  }
}
export function uploads(app: App, s: Service) {
  let processing = 0
  app.post(base + '/uploads', async (c) => {
    const { expectedArchiveSha256: hash, expectedCompressedBytes: bytes } = request.parse(
      await c.req.json()
    )
    key.parse(c.req.header('idempotency-key'))
    return locked(s.db, async (tx) => {
      const actor = await access(tx, c)
      const old = await one(
        tx,
        `SELECT * FROM uploads WHERE ${owner} AND hash=?`,
        ...scope(actor),
        hash
      )
      if (old && Number(old.expires) > Date.now()) {
        requireThat(Number(old.bytes) === bytes, 409, 'upload_mismatch')
        return c.json(details(s, old))
      }
      if (old) await tx.query('DELETE FROM uploads WHERE upload=?', [old.upload])
      await quota(tx, actor.uid, bytes)
      await rate(tx, actor.uid)
      const upload = id(),
        policy = seal(s, upload, id()),
        expires = Date.now() + 15 * minute
      await tx.query(
        'INSERT INTO uploads(upload,uid,pid,org,hash,bytes,policy,expires) VALUES(?,?,?,?,?,?,?,?)',
        [upload, ...scope(actor), hash, bytes, policy, expires]
      )
      await audit(tx, actor.uid, 'package_upload', upload)
      return c.json(details(s, { upload, policy, expires }), 201)
    })
  })
  app.post(base + '/transfer/:upload', async (c) => {
    const upload = ident.parse(c.req.param('upload'))
    const row = await one(
      s.db,
      'SELECT * FROM uploads WHERE upload=? AND expires>?',
      upload,
      Date.now()
    )
    requireThat(row, 410, 'upload_expired')
    const length = Number(c.req.header('content-length'))
    requireThat(
      length > Number(row.bytes) && length < Number(row.bytes) + 16384,
      400,
      'invalid_upload_size'
    )
    requireThat(processing < 3, 503, 'storage_busy')
    processing++
    try {
      const form = await c.req.formData(),
        file = form.get('file')
      requireThat(
        equal(open(s, upload, row.policy), String(form.get('proof'))),
        403,
        'invalid_policy'
      )
      requireThat(
        file instanceof File && file.size === Number(row.bytes),
        400,
        'invalid_upload_size'
      )
      const data = Buffer.from(await file.arrayBuffer())
      requireThat(sha(data) === row.hash, 400, 'archive_digest_mismatch')
      return await locked(s.db, async (tx) => {
        requireThat(
          await one(
            tx,
            'SELECT upload FROM uploads WHERE upload=? AND expires>?',
            upload,
            Date.now()
          ),
          410,
          'upload_expired'
        )
        if (!row.uploaded) await store(s, data)
        await tx.query('UPDATE uploads SET uploaded=1 WHERE upload=?', [upload])
        return c.body(null, 204)
      })
    } finally {
      processing--
    }
  })
  app.post(base + '/uploads/:upload/finalize', async (c) => {
    const upload = ident.parse(c.req.param('upload'))
    const { releaseNotes } = z
      .object({ releaseNotes: z.string().max(8192).default('') })
      .parse(await c.req.json())
    const before = await access(s.db, c)
    const record = await one(
      s.db,
      `SELECT * FROM uploads WHERE upload=? AND ${owner} AND uploaded=1 AND expires>?`,
      upload,
      ...scope(before),
      Date.now()
    )
    requireThat(record, 410, 'upload_expired')
    requireThat(processing < 3, 503, 'storage_busy')
    processing++
    const inspected = await codec
      .inspectPackage(objectPath(s, record.hash), String(record.hash))
      .catch(() => null)
      .finally(() => {
        processing--
      })
    requireThat(inspected, 400, 'skill_package_invalid')
    const { manifest, kind, name, packageDigest } = inspected
    const { versionId, packageId, description } = manifest
    return locked(s.db, async (tx) => {
      const actor = await access(tx, c)
      requireThat(
        await one(
          tx,
          `SELECT upload FROM uploads WHERE upload=? AND ${owner} AND expires>?`,
          upload,
          ...scope(actor),
          Date.now()
        ),
        410,
        'upload_expired'
      )
      const existing = await one(tx, 'SELECT * FROM packages WHERE package=?', packageId)
      if (existing) {
        const pkg = await owned(tx, actor, packageId, kind)
        requireThat(pkg.name === name, 409, 'package_name_conflict')
        const prior = await one(
          tx,
          'SELECT hash,metadata FROM versions WHERE package=? AND version=?',
          packageId,
          versionId
        )
        if (prior) {
          requireThat(prior.hash === record.hash, 409, 'version_conflict')
          await tx.query('UPDATE uploads SET finalized=? WHERE upload=?', [packageId, upload])
          return c.json({ version: JSON.parse(String(prior.metadata)) })
        }
      } else {
        requireThat(
          !(await one(
            tx,
            `SELECT package FROM packages WHERE ${owner} AND kind=? AND name=?`,
            ...scope(actor),
            kind,
            name
          )),
          409,
          'package_name_conflict'
        )
        await tx.query(
          'INSERT INTO packages(package,uid,pid,org,kind,name,current_version,created) VALUES(?,?,?,?,?,?,?,?)',
          [packageId, ...scope(actor), kind, name, versionId, Date.now()]
        )
      }
      const value = {
        packageId,
        versionId,
        name,
        description,
        packageDigest,
        manifest,
        releaseNotes,
        createdAt: iso(Date.now()),
        archiveSha256: record.hash,
        compressedBytes: Number(record.bytes)
      }
      await tx.query(
        'INSERT INTO versions(package,version,hash,bytes,metadata,created) VALUES(?,?,?,?,?,?)',
        [packageId, versionId, record.hash, record.bytes, JSON.stringify(value), Date.now()]
      )
      await tx.query('UPDATE packages SET current_version=? WHERE package=?', [
        versionId,
        packageId
      ])
      await tx.query('UPDATE uploads SET finalized=? WHERE upload=?', [packageId, upload])
      await audit(tx, actor.uid, 'version_created', packageId)
      return c.json({ version: value })
    })
  })
}
