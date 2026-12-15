import { html } from 'hono/html'
import type { Context } from 'hono'
import { z } from 'zod'
import {
  audit,
  day,
  digest,
  id,
  locked,
  minute,
  one,
  requireThat,
  text,
  type App,
  type DB,
  type Service,
  type SqlRow
} from '../core.js'
import { access } from '../sessions.js'
import { ident, iso, key, rate, read, removePackage } from './storage.js'
import { owned, version } from './uploads.js'

const live = 'l.revoked IS NULL AND l.expires>?'
const links =
  'SELECT l.*,p.name,p.kind,p.uid,p.pid,p.org,p.current_version FROM shares l JOIN packages p ON p.package=l.package'
const audience = z.enum(['public', 'team', 'private'])
const create = z.object({
  pinnedVersionId: ident.optional(),
  mode: z.literal('canonical').optional(),
  audience: audience.default('private'),
  expiresInDays: z.number().int().min(1).max(365).default(30)
})
const makeGrant = z.object({
  versionId: ident.optional(),
  installTarget: z.enum(['local', 'remote']).optional()
})
function linkInfo(s: Service, r: SqlRow) {
  return {
    id: r.link,
    packageId: r.package,
    name: r.name,
    description: r.description ?? '',
    canonical: !!r.canonical,
    pinnedVersionId: r.pin ?? undefined,
    audience: r.audience,
    url: `${s.origins.share}/${r.kind}s/share/${r.link}`,
    createdAt: iso(r.created),
    expiresAt: iso(r.expires)
  }
}
async function link(tx: DB, kind: string, value: unknown) {
  const row = await one(
    tx,
    `${links} WHERE l.link=? AND p.kind=? AND ${live} AND EXISTS(SELECT uid FROM accounts a WHERE a.uid=p.uid AND a.disabled=0)`,
    ident.parse(value),
    kind,
    Date.now()
  )
  requireThat(row, 404, 'share_not_found')
  return row
}
async function allowed(tx: DB, r: SqlRow, actor?: SqlRow) {
  if (r.audience === 'public') return
  requireThat(actor, 401, 'share_sign_in_required')
  if (actor.uid === r.uid) return
  requireThat(
    r.audience === 'team' &&
      r.org &&
      actor.oid === r.org &&
      (await one(tx, 'SELECT uid FROM members WHERE uid=? AND oid=?', actor.uid, r.org)),
    403,
    'share_access_denied'
  )
}
async function resolve(tx: DB, kind: string, c: Context, requested?: string) {
  const r = await link(tx, kind, c.req.param('link'))
  requireThat(
    r.audience === 'public' || c.req.header('authorization'),
    401,
    'share_sign_in_required'
  )
  const actor = r.audience === 'public' ? undefined : await access(tx, c)
  await allowed(tx, r, actor)
  const vid = r.pin ?? r.current_version
  requireThat(!requested || requested === vid, 409, 'share_moved')
  const meta = await version(tx, r, vid)
  return {
    r,
    actor,
    meta: { ...meta, publisher: { displayName: null }, publishedAt: iso(r.updated) }
  }
}
async function grant(s: Service, tx: DB, r: SqlRow, meta: Record<string, unknown>, actor?: SqlRow) {
  const token = id(),
    expires = Date.now() + 5 * minute
  await tx.query(
    'INSERT INTO downloads(digest,package,version,link,sid,expires) VALUES(?,?,?,?,?,?)',
    [digest(token), r.package, meta.versionId, r.link ?? null, actor?.sid ?? null, expires]
  )
  return {
    grant: { url: `${s.origins.content}/content/download/${token}`, expiresAt: iso(expires) },
    version: meta
  }
}
async function authorizeDownload(tx: DB, token: string) {
  const d = await one(
    tx,
    `SELECT d.*,v.hash,p.kind,p.uid,p.org FROM downloads d JOIN versions v ON d.package=v.package AND d.version=v.version JOIN packages p ON p.package=d.package JOIN accounts a ON a.uid=p.uid WHERE d.digest=? AND d.expires>? AND a.disabled=0`,
    digest(token),
    Date.now()
  )
  requireThat(d, 404, 'download_expired')
  const actor = d.sid
    ? await one(
        tx,
        'SELECT s.uid,p.oid FROM sessions s JOIN profiles p ON p.pid=s.pid JOIN accounts a ON s.uid=a.uid WHERE s.sid=? AND s.until_ms>? AND a.disabled=0',
        d.sid,
        Date.now()
      )
    : undefined
  if (d.link) {
    const r = await link(tx, String(d.kind), d.link)
    await allowed(tx, r, actor)
    requireThat((r.pin ?? r.current_version) === d.version, 409, 'share_moved')
  } else
    requireThat(actor && actor.uid === d.uid && (actor.oid ?? '') === d.org, 403, 'access_denied')
  return d.hash
}
export function packageRoutes(app: App, s: Service) {
  app.get('/content/download/:token', async (c) => {
    const hash = await locked(s.db, (tx) =>
      authorizeDownload(tx, ident.parse(c.req.param('token')))
    )
    const buffer = await read(s, hash)
    return c.body(new Uint8Array(buffer), 200, {
      'content-type': 'application/vnd.orca.skill+tar+gzip',
      'content-length': String(buffer.length),
      'content-disposition': 'attachment; filename="package.tar.gz"'
    })
  })
  for (const kind of ['skill', 'bot']) {
    const packages = `/v1/${kind}-packages`,
      shares = `/v1/${kind}-shares`
    app.get(packages + '/by-name/:name', async (c) =>
      locked(s.db, async (tx) => {
        const actor = await access(tx, c)
        const p = await one(
          tx,
          'SELECT package FROM packages WHERE uid=? AND pid=? AND org=? AND kind=? AND name=?',
          actor.uid,
          actor.pid,
          actor.oid ?? '',
          kind,
          text.parse(c.req.param('name'))
        )
        requireThat(p, 404, 'package_not_found')
        return c.json({ package: { id: p.package } })
      })
    )
    app.get(packages + '/:pkg', async (c) =>
      locked(s.db, async (tx) => {
        const pkg = await owned(
          tx,
          await access(tx, c),
          ident.parse(c.req.param('pkg')),
          kind === 'bot' ? kind : undefined
        )
        const all = await tx.query(
          'SELECT metadata FROM versions WHERE package=? ORDER BY created DESC',
          [pkg.package]
        )
        const versions = all.map((v) => JSON.parse(String(v.metadata)))
        const visible = await tx.query(`${links} WHERE p.package=? AND ${live}`, [
          pkg.package,
          Date.now()
        ])
        return c.json({
          package: {
            id: pkg.package,
            name: pkg.name,
            description: versions[0]?.description,
            createdAt: iso(pkg.created),
            canManage: true,
            versions,
            management: { shares: visible.map((r) => linkInfo(s, r)) }
          }
        })
      })
    )
    app.delete(packages + '/:pkg', async (c) =>
      locked(s.db, async (tx) => {
        const actor = await access(tx, c),
          pkg = await owned(tx, actor, ident.parse(c.req.param('pkg')), kind)
        await removePackage(tx, pkg.package)
        await audit(tx, actor.uid, 'package_deleted', pkg.package)
        return c.body(null, 204)
      })
    )
    app.post(packages + '/:pkg/versions/:vid/download-grants', async (c) =>
      locked(s.db, async (tx) => {
        const actor = await access(tx, c),
          pkg = await owned(tx, actor, ident.parse(c.req.param('pkg')), kind)
        return c.json(
          await grant(s, tx, pkg, await version(tx, pkg, ident.parse(c.req.param('vid'))), actor)
        )
      })
    )
    app.post(packages + '/:pkg/shares', async (c) =>
      locked(s.db, async (tx) => {
        const actor = await access(tx, c),
          pkg = await owned(tx, actor, ident.parse(c.req.param('pkg')), kind)
        const data = create.parse(await c.req.json())
        const ref = digest(
          JSON.stringify([
            'link',
            actor.uid,
            pkg.package,
            key.parse(c.req.header('idempotency-key'))
          ])
        )
        const input = digest(JSON.stringify(data))
        const receipt = await one(tx, 'SELECT * FROM receipts WHERE ref=?', ref)
        if (receipt) {
          requireThat(input === receipt.input, 409, 'idempotency_conflict')
          const saved = JSON.parse(String(receipt.result))
          const current = await link(tx, kind, saved.id)
          requireThat((current.pin ?? undefined) === saved.pinnedVersionId, 409, 'share_moved')
          return c.json({ share: { ...linkInfo(s, current), created: saved.created } })
        }
        requireThat(data.audience !== 'team' || actor.oid, 400, 'team_required')
        const pin = data.pinnedVersionId ?? (kind === 'bot' ? pkg.current_version : null)
        if (pin) await version(tx, pkg, pin)
        await rate(tx, actor.uid)
        const now = Date.now(),
          expires = now + data.expiresInDays * day
        const existing =
          data.mode === 'canonical'
            ? await one(
                tx,
                `${links} WHERE p.package=? AND l.canonical=1 AND ${live}`,
                pkg.package,
                now
              )
            : null
        if (existing && existing.pin !== pin)
          await tx.query('DELETE FROM downloads WHERE link=?', [existing.link])
        const candidate = existing?.link ?? id()
        if (existing)
          await tx.query('UPDATE shares SET pin=?,updated=? WHERE link=?', [pin, now, candidate])
        else
          await tx.query(
            'INSERT INTO shares(link,package,pin,canonical,audience,created,updated,expires) VALUES(?,?,?,?,?,?,?,?)',
            [candidate, pkg.package, pin, Number(!!data.mode), data.audience, now, now, expires]
          )
        const share = { ...linkInfo(s, await link(tx, kind, candidate)), created: !existing }
        await tx.query('INSERT INTO receipts(ref,uid,input,result,expires) VALUES(?,?,?,?,?)', [
          ref,
          actor.uid,
          input,
          JSON.stringify(share),
          expires
        ])
        await audit(tx, actor.uid, 'share_created', pkg.package)
        return c.json({ share })
      })
    )
    app.get(shares, async (c) =>
      locked(s.db, async (tx) => {
        const actor = await access(tx, c)
        const rows = await tx.query(
          `${links} WHERE p.uid=? AND p.pid=? AND p.org=? AND p.kind=? AND ${live} ORDER BY l.created DESC`,
          [actor.uid, actor.pid, actor.oid ?? '', kind, Date.now()]
        )
        const values = []
        for (const r of rows)
          values.push({
            ...linkInfo(s, r),
            description: (await version(tx, r, r.pin ?? r.current_version)).description
          })
        return c.json({ shares: values })
      })
    )
    app.get(shares + '/:link', async (c) =>
      locked(s.db, async (tx) => {
        const { r, meta } = await resolve(tx, kind, c, c.req.query('versionId'))
        return c.json({ share: { id: r.link, version: meta } })
      })
    )
    app.post(shares + '/:link/download-grants', async (c) =>
      locked(s.db, async (tx) => {
        const { r, actor, meta } = await resolve(
          tx,
          kind,
          c,
          makeGrant.parse(await c.req.json()).versionId
        )
        return c.json(await grant(s, tx, r, meta, actor))
      })
    )
    app.on(['PATCH', 'DELETE'], shares + '/:link', async (c) =>
      locked(s.db, async (tx) => {
        const actor = await access(tx, c),
          r = await link(tx, kind, c.req.param('link'))
        await owned(tx, actor, String(r.package), kind)
        if (c.req.method === 'DELETE') {
          await tx.query('DELETE FROM downloads WHERE link=?', [r.link])
          await tx.query('UPDATE shares SET revoked=? WHERE link=?', [Date.now(), r.link])
          await audit(tx, actor.uid, 'share_revoked', r.package)
          return c.body(null, 204)
        }
        const data = z
          .object({ expectedVersionId: ident, pinnedVersionId: ident })
          .parse(await c.req.json())
        requireThat(
          data.expectedVersionId === (r.pin ?? r.current_version) || r.pin === data.pinnedVersionId,
          409,
          'share_moved'
        )
        await version(tx, r, data.pinnedVersionId)
        if (r.pin !== data.pinnedVersionId)
          await tx.query('DELETE FROM downloads WHERE link=?', [r.link])
        await tx.query('UPDATE shares SET pin=?,updated=? WHERE link=?', [
          data.pinnedVersionId,
          Date.now(),
          r.link
        ])
        await audit(tx, actor.uid, 'share_moved', r.package)
        return c.json({ share: linkInfo(s, { ...r, pin: data.pinnedVersionId }) })
      })
    )
    app.get(`/${kind}s/share/:link`, async (c) => {
      const r = await link(s.db, kind, c.req.param('link'))
      const meta =
        r.audience === 'public' ? await version(s.db, r, r.pin ?? r.current_version) : null
      const title = meta?.manifest?.displayName ?? meta?.name ?? '受限分享'
      const url = `orca-${s.namespace}://${kind}s/share/${r.link}`
      return c.html(
        html`<!doctype html>
          <html lang="zh-Hans">
            <meta charset="utf-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1" />
            <title>${title}</title>
            <main>
              <p>Orca · ${kind === 'bot' ? 'Bot' : 'Skill'}</p>
              <h1>${title}</h1>
              <p>${meta?.description ?? '请用有权限的账号登录客户端查看。'}</p>
              <p>到期：${iso(r.expires)}</p>
              <p>请核对发布者，审阅包内文件后再安装。</p>
              <a href="${url}">在私有版 Orca 中预览</a>
            </main>
          </html>`
      )
    })
  }
}
