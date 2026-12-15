import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import type { Context } from 'hono'
import { z } from 'zod'
import {
  audit,
  checkOtp,
  day,
  digest,
  email,
  equal,
  hashPassword,
  id,
  locked,
  minute,
  one,
  open,
  password,
  requireThat,
  seal,
  text,
  totpSecret,
  type App,
  type DB,
  type Service,
  type SqlRow
} from './core.js'
import { orgs, revoke } from './sessions.js'

const cookie = '__Host-orca-private'
export async function browser(tx: DB, c: Context, requireFresh = false) {
  const token = getCookie(c, cookie)
  const row =
    token &&
    (await one(
      tx,
      `SELECT a.uid,a.admin,a.email,a.mfa,w.verified FROM accounts a JOIN web_sessions w ON a.uid=w.uid WHERE w.digest=? AND w.expires>? AND a.disabled=0`,
      digest(token),
      Date.now()
    ))
  requireThat(row, 401, 'sign_in_required')
  requireThat(
    !requireFresh || Number(row.verified) > Date.now() - 15 * minute,
    401,
    'recent_sign_in_required'
  )
  return row
}
export async function webLogin(tx: DB, c: Context, uid: unknown, fresh = true) {
  const token = id()
  const previous = getCookie(c, cookie)
  if (previous) await tx.query('DELETE FROM web_sessions WHERE digest=?', [digest(previous)])
  await tx.query('INSERT INTO web_sessions(digest,uid,expires,verified) VALUES(?,?,?,?)', [
    digest(token),
    uid,
    Date.now() + 8 * 60 * minute,
    fresh ? Date.now() : 0
  ])
  setCookie(c, cookie, token, {
    secure: true,
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: 28800
  })
  await audit(tx, uid, 'browser_sign_in', uid)
}
export async function invitation(
  s: Service,
  tx: DB,
  kind: 'bootstrap' | 'join' | 'reset',
  address: string,
  oid?: string,
  memberRole?: string
) {
  const token = id(),
    now = Date.now(),
    expires = now + (kind === 'join' ? 3 * day : 30 * minute)
  await tx.query('DELETE FROM invites WHERE email=? AND kind=? AND COALESCE(oid,?)=?', [
    address,
    kind,
    '',
    oid ?? ''
  ])
  await tx.query(
    'INSERT INTO invites(digest,kind,email,oid,role,created,expires) VALUES(?,?,?,?,?,?,?)',
    [digest(token), kind, address, oid ?? null, memberRole ?? null, now, expires]
  )
  const url = `${s.issuer}/console#invitation=${token}`
  if (kind !== 'bootstrap') {
    const mid = id()
    const message = {
      to: address,
      subject: kind === 'reset' ? '重置私有云密码' : '加入私有云团队',
      text: `请在自己的浏览器打开此一次性链接，未发起此操作请忽略。\n${url}`
    }
    await tx.query('INSERT INTO mail_queue(mid,payload,available,expires) VALUES(?,?,?,?)', [
      mid,
      seal(s, mid, JSON.stringify(message)),
      now,
      expires
    ])
  }
  return url
}
export function bootstrap(s: Service, address: string) {
  return locked(s.db, async (tx) => {
    requireThat(!(await one(tx, 'SELECT uid FROM accounts LIMIT 1')), 409, 'already_initialized')
    await tx.query("DELETE FROM invites WHERE kind='bootstrap'")
    return invitation(s, tx, 'bootstrap', email.parse(address))
  })
}
export async function flushMail(s: Service) {
  const row = await locked(s.db, async (tx) => {
    const item = await one(
      tx,
      'SELECT * FROM mail_queue WHERE available<=? AND expires>? ORDER BY available LIMIT 1',
      Date.now(),
      Date.now()
    )
    if (item)
      await tx.query('UPDATE mail_queue SET attempts=attempts+1,available=? WHERE mid=?', [
        Date.now() + Math.min(3600000, 60000 * 2 ** Number(item.attempts)),
        item.mid
      ])
    return item
  })
  if (!row) return
  const msg = JSON.parse(open(s, String(row.mid), row.payload))
  await s.deliver(msg.to, msg.subject, msg.text)
  await s.db.query('DELETE FROM mail_queue WHERE mid=?', [row.mid])
}
async function allowedInvite(tx: DB, token: string) {
  const row = await one(
    tx,
    'SELECT * FROM invites WHERE digest=? AND expires>?',
    digest(token),
    Date.now()
  )
  requireThat(row, 410, 'invitation_invalid')
  return row
}
async function consume(s: Service, c: Context) {
  const data = z
    .object({ token: text, password: password.optional(), otp: text.optional() })
    .parse(await c.req.json())
  const known = await allowedInvite(s.db, data.token)
  const hash = data.password ? await hashPassword(data.password) : null
  return locked(s.db, async (tx) => {
    const grant = await allowedInvite(tx, data.token)
    requireThat(grant.email === known.email, 409, 'invitation_changed')
    let user = await one(tx, 'SELECT * FROM accounts WHERE email=?', grant.email)
    if (grant.kind === 'reset') {
      requireThat(user && !user.disabled && hash, 403, 'reset_denied')
      const step = user.mfa
        ? checkOtp(open(s, String(user.uid), user.mfa), data.otp, Number(user.otp_step))
        : 0
      await revoke(tx, user.uid)
      await tx.query('UPDATE accounts SET password_hash=?,otp_step=? WHERE uid=?', [
        hash,
        step,
        user.uid
      ])
    } else if (user) {
      requireThat(
        grant.kind === 'join' && (await browser(tx, c, true)).uid === user.uid,
        403,
        'wrong_invitee'
      )
    } else {
      requireThat(hash, 400, 'password_required')
      const uid = id(),
        admin = grant.kind === 'bootstrap'
      let mfa = null,
        step = 0
      if (admin) {
        requireThat(
          !(await one(tx, 'SELECT uid FROM accounts LIMIT 1')),
          409,
          'already_initialized'
        )
        const enrollment = await one(
          tx,
          'SELECT secret FROM enrollments WHERE digest=?',
          digest(data.token)
        )
        requireThat(enrollment, 400, 'mfa_setup_required')
        const secret = open(s, digest(data.token), enrollment.secret)
        await tx.query('DELETE FROM enrollments WHERE digest=?', [digest(data.token)])
        step = checkOtp(secret, data.otp, 0)
        mfa = seal(s, uid, secret)
      }
      await tx.query(
        'INSERT INTO accounts(uid,email,password_hash,admin,mfa,otp_step) VALUES(?,?,?,?,?,?)',
        [uid, grant.email, hash, admin ? 1 : 0, mfa, step]
      )
      user = { uid }
    }
    if (grant.oid) {
      await tx.query(
        'INSERT INTO members(oid,uid,role) VALUES(?,?,?) ON CONFLICT(oid,uid) DO NOTHING',
        [grant.oid, user.uid, grant.role]
      )
      await audit(tx, user.uid, 'joined', grant.oid)
    }
    await tx.query('DELETE FROM invites WHERE digest=?', [digest(data.token)])
    await webLogin(tx, c, user.uid)
    return c.json({ ok: true })
  })
}
async function login(s: Service, c: Context) {
  const data = z.object({ email, password, otp: text.optional() }).parse(await c.req.json())
  const account = await one(s.db, 'SELECT * FROM accounts WHERE email=?', data.email)
  const expected = String(account?.password_hash ?? `${id()}:${id()}`)
  const computed = await hashPassword(data.password, expected.split(':')[0])
  requireThat(account && !account.disabled && equal(expected, computed), 401, 'invalid_login')
  return locked(s.db, async (tx) => {
    const user = await one(
      tx,
      'SELECT * FROM accounts WHERE uid=? AND password_hash=? AND disabled=0',
      account.uid,
      expected
    )
    requireThat(user && (!user.admin || user.mfa), 401, 'invalid_login')
    if (user.mfa) {
      const step = checkOtp(open(s, String(user.uid), user.mfa), data.otp, Number(user.otp_step))
      await tx.query('UPDATE accounts SET otp_step=? WHERE uid=?', [step, user.uid])
    }
    await webLogin(tx, c, user.uid)
    return c.json({ ok: true })
  })
}
export function webRoutes(app: App, s: Service) {
  app.post('/v1/web/invitation', async (c) => {
    const token = text.parse((await c.req.json()).token)
    return locked(s.db, async (tx) => {
      const row = await allowedInvite(tx, token)
      const exists = !!(await one(tx, 'SELECT uid FROM accounts WHERE email=?', row.email))
      let secret
      if (row.kind === 'bootstrap') {
        const existing = await one(
          tx,
          'SELECT secret FROM enrollments WHERE digest=?',
          digest(token)
        )
        secret = existing ? open(s, digest(token), existing.secret) : totpSecret()
        if (!existing)
          await tx.query('INSERT INTO enrollments(digest,secret,expires) VALUES(?,?,?)', [
            digest(token),
            seal(s, digest(token), secret),
            row.expires
          ])
      }
      const team = row.oid ? await one(tx, 'SELECT name FROM teams WHERE oid=?', row.oid) : null
      return c.json({ kind: row.kind, email: row.email, team: team?.name, exists, secret })
    })
  })
  app.post('/v1/web/accept', (c) => consume(s, c))
  app.post('/v1/web/login', (c) => login(s, c))
  app.post('/v1/web/reset', async (c) => {
    const address = email.parse((await c.req.json()).email)
    await locked(s.db, async (tx) => {
      if (await one(tx, 'SELECT uid FROM accounts WHERE email=? AND disabled=0', address))
        await invitation(s, tx, 'reset', address)
    })
    return c.json({ ok: true })
  })
  app.post('/v1/web/logout', async (c) => {
    await s.db.query('DELETE FROM web_sessions WHERE digest=?', [
      digest(getCookie(c, cookie) ?? '')
    ])
    deleteCookie(c, cookie, { path: '/', secure: true })
    return c.json({ ok: true })
  })
  app.get('/console/ticket', async (c) =>
    locked(s.db, async (tx) => {
      const ticket = digest(text.parse(c.req.query('t')))
      const row = await one(
        tx,
        `SELECT s.uid FROM tickets t JOIN sessions s ON s.sid=t.sid JOIN accounts a ON a.uid=s.uid WHERE t.digest=? AND t.expires>? AND s.until_ms>? AND a.disabled=0`,
        ticket,
        Date.now(),
        Date.now()
      )
      requireThat(row, 410, 'ticket_expired')
      await tx.query('DELETE FROM tickets WHERE digest=?', [ticket])
      await webLogin(tx, c, row.uid, false)
      return c.redirect('/console', 303)
    })
  )
  app.get('/v1/web/me', async (c) => {
    const user = await browser(s.db, c)
    const sessions = await s.db.query(
      `SELECT s.sid,s.label,s.last_seen,s.until_ms,h.hid,h.issued FROM sessions s LEFT JOIN hosts h ON s.sid=h.sid WHERE s.uid=? AND s.until_ms>? ORDER BY s.last_seen DESC`,
      [user.uid, Date.now()]
    )
    const teams = await orgs(s.db, user.uid)
    const provider = s.oidc.find(
      (p) =>
        !user.admin &&
        String(user.email).endsWith('@' + p.domain) &&
        teams.some((t) => t.orgId === p.orgId)
    )
    const sso = provider
      ? {
          domain: provider.domain,
          linked: !!(await one(
            s.db,
            'SELECT uid FROM sso_bindings WHERE uid=? AND oid=? AND issuer=?',
            user.uid,
            provider.orgId,
            provider.issuer
          ))
        }
      : undefined
    return c.json({
      email: user.email,
      uid: user.uid,
      admin: !!user.admin,
      instance: s.instance,
      teams,
      sso,
      sessions,
      verified: Number(user.verified) > Date.now() - 15 * minute
    })
  })
  app.post('/v1/web/revoke', async (c) =>
    locked(s.db, async (tx) => {
      const user = await browser(tx, c, true)
      const body = z
        .object({ sid: text.optional(), all: z.literal(true).optional() })
        .parse(await c.req.json())
      requireThat(body.sid || body.all, 400, 'missing_device')
      await revoke(tx, user.uid, body.sid)
      return c.json({ ok: true })
    })
  )
  app.get('/v1/web/admin', async (c) => {
    const user = await browser(s.db, c, true)
    requireThat(user.admin, 403, 'admin_required')
    const users = await s.db.query(
      `SELECT a.uid,a.email,a.disabled,a.admin,CASE WHEN EXISTS(SELECT 1 FROM lark_allowlist l WHERE l.uid=a.uid) THEN 1 ELSE 0 END AS lark,COUNT(s.sid) AS devices FROM accounts a LEFT JOIN sessions s ON a.uid=s.uid AND s.until_ms>? GROUP BY a.uid,a.email,a.disabled,a.admin ORDER BY a.email`,
      [Date.now()]
    )
    const events = await s.db.query('SELECT * FROM audit ORDER BY at_ms DESC LIMIT 100')
    const queue = await one(s.db, 'SELECT COUNT(*) AS count FROM mail_queue')
    return c.json({ users, events, pendingMail: Number(queue?.count) })
  })
  app.post('/v1/web/admin/lark', async (c) =>
    locked(s.db, async (tx) => {
      const admin = await browser(tx, c, true)
      requireThat(admin.admin, 403, 'admin_required')
      const { uid, allow } = z
        .strictObject({ uid: text, allow: z.boolean() })
        .parse(await c.req.json())
      requireThat(
        await one(
          tx,
          'SELECT uid FROM accounts WHERE uid=? AND disabled=0 AND NOT EXISTS(SELECT 1 FROM deletion_jobs j WHERE j.uid=accounts.uid)',
          uid
        ),
        403,
        'inactive_account'
      )
      const granted = await one(tx, 'SELECT uid FROM lark_allowlist WHERE uid=?', uid)
      if (!!granted !== allow) {
        await tx.query(
          allow
            ? 'INSERT INTO lark_allowlist(uid) VALUES(?)'
            : 'DELETE FROM lark_allowlist WHERE uid=?',
          [uid]
        )
        await audit(tx, admin.uid, allow ? 'lark_allowed' : 'lark_revoked', uid)
      }
      return c.json({ ok: true })
    })
  )
  app.post('/v1/web/admin/account', async (c) =>
    locked(s.db, async (tx) => {
      const admin = await browser(tx, c, true)
      requireThat(admin.admin, 403, 'admin_required')
      const { uid, disabled } = z
        .object({ uid: text, disabled: z.boolean() })
        .parse(await c.req.json())
      requireThat(
        await one(
          tx,
          'SELECT uid FROM accounts WHERE uid=? AND admin=0 AND NOT EXISTS(SELECT 1 FROM deletion_jobs j WHERE j.uid=accounts.uid)',
          uid
        ),
        403,
        'protected_account'
      )
      await tx.query('UPDATE accounts SET disabled=? WHERE uid=?', [disabled ? 1 : 0, uid])
      if (disabled) {
        await tx.query('DELETE FROM lark_allowlist WHERE uid=?', [uid])
        await revoke(tx, uid)
      }
      await audit(tx, admin.uid, disabled ? 'disabled' : 'enabled', uid)
      return c.json({ ok: true })
    })
  )
}
