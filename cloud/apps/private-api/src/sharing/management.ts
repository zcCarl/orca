import { z } from 'zod'
import {
  audit,
  day,
  digest,
  id,
  locked,
  one,
  requireThat,
  type App,
  type Service,
  type SqlRow
} from '../core.js'
import { browser } from '../web.js'
import { ident, rate } from './storage.js'
import { version } from './uploads.js'

const target = z.object({
  audience: z.enum(['private', 'team', 'public']),
  days: z.number().int().min(1).max(365),
  pin: ident.nullable()
})
const current = { link: ident, expected: z.number().int().positive() }
const command = z.discriminatedUnion('action', [
  target.extend({ action: z.literal('create'), packageId: ident, request: ident }),
  target.extend({ action: z.literal('change'), ...current }),
  z.object({ action: z.literal('revoke'), ...current })
])
const owner = `p.uid=? AND (p.org='' OR EXISTS(SELECT 1 FROM members m WHERE m.uid=p.uid AND m.oid=p.org))`
function describe(s: Service, r: SqlRow) {
  return {
    link: r.link,
    url: `${s.origins.share}/${r.kind}s/share/${r.link}`,
    pin: r.pin,
    audience: r.audience,
    expires: Number(r.expires),
    updated: Number(r.updated),
    canonical: !!r.canonical
  }
}
export function shareAdminRoutes(app: App, s: Service) {
  app.get('/v1/web/sharing', async (c) =>
    locked(s.db, async (tx) => {
      const user = await browser(tx, c, true)
      const packages = await tx.query(
        `SELECT p.*,t.name AS team FROM packages p LEFT JOIN teams t ON t.oid=p.org WHERE ${owner} ORDER BY p.created DESC`,
        [user.uid]
      )
      const versions = await tx.query(
        `SELECT v.package,v.version,v.created,v.hash FROM versions v JOIN packages p ON v.package=p.package WHERE ${owner} ORDER BY v.created DESC`,
        [user.uid]
      )
      const links = await tx.query(
        `SELECT l.*,p.kind FROM shares l JOIN packages p ON l.package=p.package WHERE ${owner} AND l.revoked IS NULL AND l.expires>? ORDER BY l.updated DESC`,
        [user.uid, Date.now()]
      )
      return c.json({
        packages: packages.map((p) => ({
          packageId: p.package,
          name: p.name,
          kind: p.kind,
          team: p.team,
          profile: p.pid,
          current: p.current_version,
          versions: versions
            .filter((v) => v.package === p.package)
            .map((v) => ({ id: v.version, created: Number(v.created), hash: v.hash })),
          links: links.filter((l) => l.package === p.package).map((l) => describe(s, l))
        }))
      })
    })
  )
  app.post('/v1/web/sharing', async (c) =>
    locked(s.db, async (tx) => {
      const user = await browser(tx, c, true),
        cmd = command.parse(await c.req.json()),
        now = Date.now()
      const item =
        cmd.action === 'create'
          ? await one(
              tx,
              `SELECT p.* FROM packages p WHERE ${owner} AND p.package=?`,
              user.uid,
              cmd.packageId
            )
          : await one(
              tx,
              `SELECT p.*,l.link,l.updated,l.revoked,l.expires FROM packages p JOIN shares l ON l.package=p.package WHERE ${owner} AND l.link=?`,
              user.uid,
              cmd.link
            )
      requireThat(item, 404, 'share_not_found')
      if (cmd.action !== 'create') {
        requireThat(!item.revoked && Number(item.expires) > now, 404, 'share_not_found')
        requireThat(Number(item.updated) === cmd.expected, 409, 'share_moved')
        await tx.query('DELETE FROM downloads WHERE link=?', [cmd.link])
      }
      if (cmd.action === 'revoke') {
        await tx.query('UPDATE shares SET revoked=? WHERE link=?', [now, cmd.link])
        await audit(tx, user.uid, 'share_revoked', item.package)
        return c.json({ ok: true })
      }
      requireThat(cmd.audience !== 'team' || item.org, 400, 'team_required')
      requireThat(item.kind !== 'bot' || cmd.pin, 400, 'version_required')
      if (cmd.pin) await version(tx, item, cmd.pin)
      const expires = now + cmd.days * day
      if (cmd.action === 'create') {
        const stamp = digest(JSON.stringify(['console-share', user.uid, cmd.request]))
        const check = digest(JSON.stringify(cmd))
        const old = await one(tx, 'SELECT input FROM receipts WHERE ref=?', stamp)
        if (old) {
          requireThat(old.input === check, 409, 'idempotency_conflict')
          return c.json({ ok: true })
        }
        await rate(tx, user.uid)
        await tx.query(
          'INSERT INTO shares(link,package,pin,canonical,audience,created,updated,expires) VALUES(?,?,?,0,?,?,?,?)',
          [id(), item.package, cmd.pin, cmd.audience, now, now, expires]
        )
        await tx.query('INSERT INTO receipts(ref,uid,input,result,expires) VALUES(?,?,?,?,?)', [
          stamp,
          user.uid,
          check,
          '{}',
          expires
        ])
        await audit(tx, user.uid, 'share_created', item.package)
      } else {
        await tx.query('UPDATE shares SET audience=?,pin=?,updated=?,expires=? WHERE link=?', [
          cmd.audience,
          cmd.pin,
          Math.max(now, cmd.expected + 1),
          expires,
          cmd.link
        ])
      }
      await audit(tx, user.uid, 'share_access_' + cmd.audience, item.package)
      return c.json({ ok: true })
    })
  )
}
