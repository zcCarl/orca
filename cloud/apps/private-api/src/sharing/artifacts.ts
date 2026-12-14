import { html } from 'hono/html'
import { z } from 'zod'
import {
  audit,
  day,
  digest,
  equal,
  id,
  locked,
  one,
  open,
  requireThat,
  seal,
  type App,
  type Service,
  type SqlRow
} from '../core.js'
import { access } from '../sessions.js'
import { iso, ident, mb, key, quota, rate, read, store, codec } from './storage.js'

const artifact = z.object({
  content: z.string(),
  contentType: z.enum(['text/html', 'text/markdown']),
  fileName: z.string().min(1).max(512),
  title: z.string().max(512).optional()
})
const path = '/v1/artifacts'
const owner = 'uid=? AND pid=? AND org=?'
const scope = (a: SqlRow) => [a.uid, a.pid, a.oid ?? '']
const live = 'deleted IS NULL AND expires>?'
export function item(s: Service, a: SqlRow) {
  return {
    artifact: {
      version: 1,
      slug: a.slug,
      title: a.title,
      originalFileName: a.filename,
      sourceContentType: a.mime,
      renderedContentType: 'text/html',
      createdAt: iso(a.created),
      updatedAt: iso(a.updated),
      expiresAt: iso(a.expires),
      byteSize: Number(a.bytes),
      deletedAt: null
    },
    shareUrl: `${s.origins.share}/a/${a.slug}`
  }
}
export function artifacts(app: App, s: Service) {
  app.get(path, async (c) =>
    locked(s.db, async (tx) => {
      const actor = await access(tx, c),
        cursor = ident.optional().parse(c.req.query('cursor'))
      const rows = await tx.query(
        `SELECT * FROM artifacts WHERE ${owner} AND ${live} ${cursor ? 'AND slug>?' : ''} ORDER BY slug LIMIT 51`,
        [...scope(actor), Date.now(), ...(cursor ? [cursor] : [])]
      )
      return c.json({
        artifacts: rows.slice(0, 50).map((r) => item(s, r)),
        nextCursor: rows.length > 50 ? rows[49]?.slug : undefined
      })
    })
  )
  app.post(path, async (c) => {
    const replay = key.parse(c.req.header('idempotency-key'))
    const data = artifact.parse(await c.req.json()),
      bytes = Buffer.from(data.content)
    requireThat(bytes.length <= 10 * mb, 400, 'artifact_too_large')
    return locked(s.db, async (tx) => {
      const actor = await access(tx, c),
        ref = digest(JSON.stringify(['artifact', ...scope(actor), replay])),
        input = digest(JSON.stringify(data))
      const receipt = await one(tx, 'SELECT * FROM receipts WHERE ref=?', ref)
      if (receipt) {
        requireThat(receipt.input === input, 409, 'idempotency_conflict')
        const old = JSON.parse(open(s, ref, receipt.result))
        requireThat(
          await one(
            tx,
            `SELECT slug FROM artifacts WHERE slug=? AND ${live}`,
            old.artifact.slug,
            Date.now()
          ),
          410,
          'artifact_expired'
        )
        return c.json(old, 201)
      }
      await rate(tx, actor.uid)
      await quota(tx, actor.uid, bytes.length)
      const hash = await store(s, bytes),
        slug = id(),
        editToken = id(),
        now = Date.now(),
        expires = now + 30 * day
      await tx.query(
        'INSERT INTO artifacts(slug,uid,pid,org,title,filename,mime,bytes,hash,edit,created,updated,expires) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          slug,
          ...scope(actor),
          data.title ?? null,
          data.fileName,
          data.contentType,
          bytes.length,
          hash,
          digest(editToken),
          now,
          now,
          expires
        ]
      )
      const result = {
        ...item(s, (await one(tx, 'SELECT * FROM artifacts WHERE slug=?', slug))!),
        editToken
      }
      await tx.query('INSERT INTO receipts(ref,uid,input,result,expires) VALUES(?,?,?,?,?)', [
        ref,
        actor.uid,
        input,
        seal(s, ref, JSON.stringify(result)),
        expires
      ])
      await audit(tx, actor.uid, 'artifact_create', slug)
      return c.json(result, 201)
    })
  })
  app.on(['PUT', 'DELETE'], path + '/:slug', async (c) => {
    const data = c.req.method === 'PUT' ? artifact.parse(await c.req.json()) : null
    const slug = ident.parse(c.req.param('slug'))
    return locked(s.db, async (tx) => {
      const actor = await access(tx, c)
      const row = await one(
        tx,
        `SELECT * FROM artifacts WHERE slug=? AND ${owner} AND ${live}`,
        slug,
        ...scope(actor),
        Date.now()
      )
      requireThat(row, 404, 'artifact_not_found')
      const proof = c.req.header('x-orca-edit-token')
      if (data || proof)
        requireThat(proof && equal(digest(proof), String(row.edit)), 403, 'invalid_edit_token')
      if (!data) {
        await tx.query('UPDATE artifacts SET deleted=? WHERE slug=?', [Date.now(), slug])
        await audit(tx, actor.uid, 'artifact_delete', slug)
        return c.body(null, 204)
      }
      const bytes = Buffer.from(data.content)
      requireThat(bytes.length <= 10 * mb, 400, 'artifact_too_large')
      await rate(tx, actor.uid)
      await quota(tx, actor.uid, bytes.length - Number(row.bytes))
      const hash = await store(s, bytes),
        now = Date.now()
      await tx.query(
        'UPDATE artifacts SET title=?,filename=?,mime=?,bytes=?,hash=?,updated=?,expires=? WHERE slug=?',
        [
          data.title ?? null,
          data.fileName,
          data.contentType,
          bytes.length,
          hash,
          now,
          now + 30 * day,
          slug
        ]
      )
      await audit(tx, actor.uid, 'artifact_update', slug)
      return c.json(item(s, (await one(tx, 'SELECT * FROM artifacts WHERE slug=?', slug))!))
    })
  })
  app.get('/a/:slug', async (c) => {
    const slug = ident.parse(c.req.param('slug'))
    const a = await lookup(s, slug)
    c.header(
      'content-security-policy',
      `default-src 'none'; frame-src ${s.origins.content}; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'`
    )
    return c.html(
      html`<!doctype html><meta charset="utf-8" /><meta
          name="viewport"
          content="width=device-width, initial-scale=1"
        /><title>${a.title || a.filename}</title
        ><style>
          body {
            margin: 0;
          }
          iframe {
            display: block;
            width: 100%;
            height: 100dvh;
            border: 0;
          }
        </style
        ><iframe
          title="${a.filename}"
          sandbox="allow-scripts"
          referrerpolicy="no-referrer"
          src="${s.origins.content}/content/${slug}"
        ></iframe>`
    )
  })
  app.get('/content/:slug', async (c) => {
    const a = await lookup(s, ident.parse(c.req.param('slug')))
    const raw = (await read(s, a.hash)).toString()
    c.header(
      'content-security-policy',
      `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; frame-ancestors ${s.origins.share}; base-uri 'none'; form-action 'none'`
    )
    c.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()')
    return c.html(a.mime === 'text/markdown' ? '<meta charset="utf-8">' + codec.markdown(raw) : raw)
  })
}
async function lookup(s: Service, slug: string) {
  const row = await one(
    s.db,
    `SELECT * FROM artifacts WHERE slug=? AND ${live} AND EXISTS(SELECT uid FROM accounts WHERE uid=artifacts.uid AND disabled=0)`,
    slug,
    Date.now()
  )
  requireThat(row, 404, 'artifact_not_found')
  return row
}
