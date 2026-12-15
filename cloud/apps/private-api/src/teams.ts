import { z } from 'zod'
import {
  audit,
  day,
  digest,
  email,
  id,
  locked,
  one,
  requireThat,
  role,
  seal,
  text,
  type App,
  type DB,
  type Service
} from './core.js'
import { browser, invitation } from './web.js'
import { retireConnector } from './connector/lifecycle.js'
import { revokeOrgShares } from './sharing/storage.js'
import { access } from './sessions.js'

async function getRole(tx: DB, oid: string, uid: unknown) {
  const member = await one(tx, 'SELECT role FROM members WHERE oid=? AND uid=?', oid, uid)
  requireThat(member, 403, 'not_a_member')
  return role.parse(member.role)
}
async function invalidate(tx: DB, uid: unknown) {
  await tx.query('DELETE FROM grants WHERE sid IN (SELECT sid FROM sessions WHERE uid=?)', [uid])
}
async function roster(tx: DB, oid: string, viewerRole: string) {
  const canManageMembers = viewerRole !== 'member'
  const rows = await tx.query(
    'SELECT a.uid,a.email,m.role FROM members m JOIN accounts a ON m.uid=a.uid WHERE m.oid=? ORDER BY a.email',
    [oid]
  )
  const pending = canManageMembers
    ? await tx.query('SELECT email,role,created FROM invites WHERE oid=? AND expires>?', [
        oid,
        Date.now()
      ])
    : []
  const reports =
    canManageMembers && (await one(tx, 'SELECT report FROM teams WHERE oid=?', oid))?.report
      ? await tx.query(
          'SELECT a.email,r.report,r.at_ms AS last_seen FROM reports r JOIN sessions s ON s.sid=r.sid JOIN accounts a ON s.uid=a.uid JOIN members m ON m.uid=a.uid AND m.oid=r.oid WHERE r.oid=?',
          [oid]
        )
      : []
  return {
    viewerRole,
    canManageMembers,
    members: rows.map((r) => ({ userId: r.uid, email: r.email, role: r.role })),
    pendingInvites: pending.map((r) => ({
      email: r.email,
      role: r.role,
      createdAt: Number(r.created)
    })),
    reports
  }
}
export function teamRoutes(app: App, s: Service) {
  app.post('/v1/web/teams', async (c) =>
    locked(s.db, async (tx) => {
      const actor = await browser(tx, c, true),
        oid = id()
      requireThat(actor.admin, 403, 'admin_required')
      const name = z
        .string()
        .trim()
        .min(1)
        .max(128)
        .parse((await c.req.json()).name)
      await tx.query('INSERT INTO teams(oid,name) VALUES(?,?)', [oid, name])
      await tx.query("INSERT INTO members(oid,uid,role) VALUES(?,?,'owner')", [oid, actor.uid])
      await audit(tx, actor.uid, 'create_org', oid)
      return c.json({ orgId: oid })
    })
  )
  for (const prefix of ['/v1/web/orgs/', '/v1/desktop/orgs/']) {
    const web = prefix.includes('/web/')
    const root = prefix + ':oid/'
    app.get(root + 'members', async (c) =>
      locked(s.db, async (tx) => {
        const actor = web ? await browser(tx, c) : await access(tx, c)
        const oid = text.parse(c.req.param('oid'))
        return c.json(await roster(tx, oid, await getRole(tx, oid, actor.uid)))
      })
    )
    for (const action of [
      'invites',
      'invites/revoke',
      'members/role',
      'members/remove',
      'policy'
    ]) {
      app.post(root + action, async (c) =>
        locked(s.db, async (tx) => {
          const actor = web ? await browser(tx, c, true) : await access(tx, c)
          const oid = text.parse(c.req.param('oid')),
            current = await getRole(tx, oid, actor.uid)
          const body = await c.req.json()
          const canManage = current === 'owner' || current === 'admin'
          if (action === 'policy') {
            requireThat(web && current === 'owner', 403, 'owner_required')
            const policy = z
              .object({
                relay: z.boolean(),
                report: z.boolean(),
                plugins: z
                  .object({
                    curated: z.boolean(),
                    community: z.boolean(),
                    memberSources: z.boolean()
                  })
                  .optional()
              })
              .parse(body)
            await tx.query('UPDATE teams SET relay=?,report=? WHERE oid=?', [
              Number(policy.relay),
              Number(policy.report),
              oid
            ])
            if (policy.plugins) {
              const { curated, community, memberSources } = policy.plugins
              await tx.query(
                'INSERT INTO plugin_policy(oid,curated,community,member_sources) VALUES(?,?,?,?) ON CONFLICT(oid) DO UPDATE SET curated=excluded.curated,community=excluded.community,member_sources=excluded.member_sources',
                [oid, Number(curated), Number(community), Number(memberSources)]
              )
            }
            if (!policy.report) await tx.query('DELETE FROM reports WHERE oid=?', [oid])
            const users = await tx.query('SELECT uid FROM members WHERE oid=?', [oid])
            for (const user of users) {
              if (!policy.relay) await invalidate(tx, user.uid)
            }
          } else if (action.startsWith('invites')) {
            const address = email.parse(body.email)
            const old = await one(
              tx,
              'SELECT role FROM invites WHERE oid=? AND email=?',
              oid,
              address
            )
            requireThat(
              current === 'owner' || (current === 'admin' && (!old || old.role === 'member')),
              403,
              'owner_required'
            )
            if (action === 'invites') {
              const next = role.parse(body.role)
              requireThat(current === 'owner' || next === 'member', 403, 'owner_required')
              requireThat(
                !(await one(
                  tx,
                  'SELECT a.uid FROM accounts a JOIN members m ON a.uid=m.uid WHERE a.email=? AND m.oid=?',
                  address,
                  oid
                )),
                409,
                'already_member'
              )
              const url = await invitation(s, tx, 'join', address, oid, next)
              await audit(tx, actor.uid, 'invite', oid)
              return c.json(web ? { url } : { ok: true })
            }
            await tx.query('DELETE FROM invites WHERE oid=? AND email=?', [oid, address])
          } else {
            const uid = text.parse(body.userId),
              target = await getRole(tx, oid, uid)
            const next = action === 'members/role' ? role.parse(body.role) : null
            const leave = uid === actor.uid && !next
            requireThat(
              leave ||
                (canManage && (current === 'owner' || (target === 'member' && next === null))),
              403,
              'owner_required'
            )
            if (target === 'owner' && next !== 'owner')
              requireThat(
                await one(
                  tx,
                  "SELECT uid FROM members WHERE oid=? AND role='owner' AND uid<>?",
                  oid,
                  uid
                ),
                409,
                'last_owner'
              )
            if (next !== target)
              await tx.query(
                'DELETE FROM project_grants WHERE oid=? AND (uid=? OR authorized_by=?)',
                [oid, uid, uid]
              )
            if (next)
              await tx.query('UPDATE members SET role=? WHERE oid=? AND uid=?', [next, oid, uid])
            else {
              await retireConnector(tx, uid, undefined, oid)
              await revokeOrgShares(tx, uid, oid)
              await tx.query('DELETE FROM sso_bindings WHERE oid=? AND uid=?', [oid, uid])
              await tx.query(
                'DELETE FROM reports WHERE oid=? AND sid IN (SELECT sid FROM sessions WHERE uid=?)',
                [oid, uid]
              )
              await tx.query('DELETE FROM members WHERE oid=? AND uid=?', [oid, uid])
              await tx.query('UPDATE profiles SET oid=NULL WHERE oid=? AND uid=?', [oid, uid])
            }
            await invalidate(tx, uid)
          }
          await audit(tx, actor.uid, action, oid)
          return c.json({ ok: true })
        })
      )
    }
  }
  app.post('/v1/desktop/agent-invites', async (c) =>
    locked(s.db, async (tx) => {
      const actor = await access(tx, c)
      const data = z
        .object({ to: email, agentName: text, requestId: text })
        .parse(await c.req.json())
      const mid = digest(JSON.stringify([actor.uid, data.requestId]))
      const sent = await one(
        tx,
        "SELECT actor FROM audit WHERE action='bot_invite' AND subject=?",
        mid
      )
      if (!sent) {
        const count = await one(
          tx,
          "SELECT COUNT(*) AS n FROM audit WHERE actor=? AND action='bot_invite' AND at_ms>?",
          actor.uid,
          Date.now() - 3600000
        )
        requireThat(Number(count?.n) < 20, 429, 'rate_limited')
        const msg = {
          to: data.to,
          subject: '私有云 Bot 邀请',
          text: `${actor.email} 邀请你使用 ${data.agentName}。请在自己的 Orca 中查看收到的邀请。`
        }
        await tx.query('INSERT INTO mail_queue(mid,payload,available,expires) VALUES(?,?,?,?)', [
          mid,
          seal(s, mid, JSON.stringify(msg)),
          Date.now(),
          Date.now() + day
        ])
        await audit(tx, actor.uid, 'bot_invite', mid)
      }
      return c.json({ sent: true })
    })
  )
}
