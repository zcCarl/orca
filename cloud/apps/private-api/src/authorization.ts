import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import {
  digest,
  equal,
  id,
  locked,
  minute,
  one,
  open,
  requireThat,
  seal,
  text,
  type App,
  type Service,
  type SqlRow
} from './core.js'
import { browser } from './web.js'
import { createSession } from './sessions.js'

const auth = '/v1/desktop/auth/'
const server = '/v1/server-sign-in/requests'
const hosted = auth + 'server-sign-in/code'
const binding = z.object({
  clientId: z.enum(['orca-desktop', 'orca-server']),
  codeChallenge: z.string().regex(/^[\w-]{43}$/),
  codeChallengeMethod: z.literal('S256'),
  nonce: text,
  state: text,
  scope: text,
  localProfileId: text,
  machineLabel: text.default('Orca Desktop'),
  machinePlatform: z.enum(['windows', 'macos', 'linux']).optional(),
  previousEmail: text.optional(),
  linkedBotNames: z.array(text).max(128).optional(),
  redirectUri: z.string().max(2048)
})
type Binding = z.infer<typeof binding>
function validate(s: Service, b: Binding) {
  const ok =
    b.clientId === 'orca-desktop'
      ? /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/auth\/callback$/.test(b.redirectUri) &&
        new URL(b.redirectUri).port !== ''
      : b.redirectUri === s.issuer + hosted
  requireThat(
    ok &&
      b.scope.split(' ').every((v) => ['openid', 'profile', 'email', 'offline_access'].includes(v)),
    400,
    'invalid_request'
  )
}
async function start(s: Service, b: Binding, remote: boolean) {
  validate(s, b)
  const rid = id(),
    claimToken = id(),
    raw = randomBytes(4).toString('hex').toUpperCase(),
    userCode = raw.slice(0, 4) + '-' + raw.slice(4)
  const expiresInSeconds = 300
  await s.db.query(
    'INSERT INTO requests(rid,display_code,claim_hash,params,state,expires) VALUES(?,?,?,?,?,?)',
    [
      rid,
      userCode,
      remote ? digest(claimToken) : null,
      JSON.stringify(b),
      'pending',
      Date.now() + expiresInSeconds * 1000
    ]
  )
  return {
    requestId: rid,
    claimToken,
    userCode,
    verificationUrl: `${s.issuer}/device?request=${rid}`,
    intervalSeconds: 3,
    expiresInSeconds
  }
}
function info(row: SqlRow): Binding {
  return binding.parse(JSON.parse(String(row.params)))
}
export function authorizationRoutes(app: App, s: Service) {
  app.get(auth + 'clients/:clientId', (c) =>
    ['orca-desktop', 'orca-server'].includes(c.req.param('clientId') ?? '')
      ? c.json({ enabled: true })
      : c.notFound()
  )
  app.get(hosted, async (c) => {
    const { state, code } = z.object({ state: text, code: text }).parse(c.req.query())
    const row = await one(
      s.db,
      "SELECT * FROM requests WHERE code_hash=? AND claim_hash IS NULL AND state='approved' AND expires>?",
      digest(code),
      Date.now()
    )
    requireThat(
      row && info(row).clientId === 'orca-server' && equal(info(row).state, state),
      410,
      'request_expired'
    )
    return c.text(
      'Paste the full callback URL from the address bar into the terminal that requested sign-in. Do not share this URL.'
    )
  })
  app.get(auth + 'authorize', async (c) => {
    const q = c.req.query()
    requireThat(q.response_type === 'code', 400, 'invalid_request')
    const b = binding.parse({
      clientId: q.client_id,
      codeChallenge: q.code_challenge,
      codeChallengeMethod: q.code_challenge_method,
      scope: q.scope,
      nonce: q.nonce,
      state: q.state,
      localProfileId: q.local_profile_id,
      redirectUri: q.redirect_uri,
      machineLabel: q.machine_label,
      machinePlatform: q.machine_platform
    })
    return c.redirect((await start(s, b, false)).verificationUrl, 303)
  })
  app.post(server, async (c) => {
    const b = binding.parse({ ...(await c.req.json()), redirectUri: s.issuer + hosted })
    requireThat(b.clientId === 'orca-server', 400, 'unauthorized_client')
    return c.json(await start(s, b, true), 201)
  })
  app.post(server + '/:op', async (c) => {
    const op = c.req.param('op')
    requireThat(op === 'poll' || op === 'close', 404, 'unknown_method')
    const { requestId, claimToken } = z
      .object({ requestId: text, claimToken: text })
      .parse(await c.req.json())
    return locked(s.db, async (tx) => {
      const row = await one(
        tx,
        'SELECT * FROM requests WHERE rid=? AND claim_hash=?',
        requestId,
        digest(claimToken)
      )
      requireThat(row, 404, 'claim_not_found')
      if (op === 'close') {
        await tx.query('DELETE FROM requests WHERE rid=?', [requestId])
        return c.json({ ok: true })
      }
      if (Number(row.expires) <= Date.now()) return c.json({ status: 'expired' })
      if (Number(row.next_poll) > Date.now())
        return c.json({ status: 'slow_down', intervalSeconds: 5 })
      await tx.query('UPDATE requests SET next_poll=? WHERE rid=?', [Date.now() + 2500, requestId])
      if (row.state === 'approved')
        return c.json({
          status: 'approved',
          code: open(s, requestId, row.result),
          redirectUri: info(row).redirectUri
        })
      return c.json({ status: row.state })
    })
  })
  app.get('/v1/web/request', async (c) => {
    await browser(s.db, c)
    const row = await one(
      s.db,
      "SELECT * FROM requests WHERE rid=? AND expires>? AND state='pending'",
      text.parse(c.req.query('id')),
      Date.now()
    )
    requireThat(row, 410, 'request_expired')
    const b = info(row)
    return c.json({
      label: b.machineLabel,
      platform: b.machinePlatform,
      remote: b.clientId === 'orca-server',
      userCode: row.claim_hash ? row.display_code : null,
      previousEmail: b.previousEmail,
      linkedBotNames: b.linkedBotNames
    })
  })
  app.post('/v1/web/approve', async (c) => {
    const { rid, allow } = z.object({ rid: text, allow: z.boolean() }).parse(await c.req.json())
    return locked(s.db, async (tx) => {
      const user = await browser(tx, c, true)
      const row = await one(
        tx,
        "SELECT * FROM requests WHERE rid=? AND expires>? AND state='pending'",
        rid,
        Date.now()
      )
      requireThat(row, 410, 'request_expired')
      const b = info(row),
        code = id()
      await tx.query('UPDATE requests SET uid=?,state=?,code_hash=?,result=? WHERE rid=?', [
        user.uid,
        allow ? 'approved' : 'denied',
        allow ? digest(code) : null,
        allow && row.claim_hash ? seal(s, rid, code) : null,
        rid
      ])
      if (row.claim_hash) return c.json({ complete: true })
      const target = new URL(b.redirectUri)
      target.searchParams.set('state', b.state)
      target.searchParams.set(allow ? 'code' : 'error', allow ? code : 'access_denied')
      return c.json({ redirect: target.href })
    })
  })
  app.post(auth + 'session', async (c) => {
    const d = z
      .object({
        code: text,
        codeVerifier: z.string().regex(/^[\w.~\-]{43,128}$/),
        nonce: text,
        state: text,
        localProfileId: text,
        redirectUri: z.string().max(2048),
        machineId: z
          .string()
          .regex(/^[\w-]{16,64}$/)
          .optional()
      })
      .parse(await c.req.json())
    return locked(s.db, async (tx) => {
      const row = await one(
        tx,
        "SELECT * FROM requests WHERE code_hash=? AND state='approved' AND expires>?",
        digest(d.code),
        Date.now()
      )
      requireThat(row, 401, 'invalid_grant')
      const b = info(row)
      requireThat(
        equal(b.codeChallenge, digest(d.codeVerifier)) &&
          b.redirectUri === d.redirectUri &&
          b.localProfileId === d.localProfileId &&
          b.nonce === d.nonce &&
          b.state === d.state,
        401,
        'invalid_grant'
      )
      await tx.query('DELETE FROM requests WHERE rid=?', [row.rid])
      return c.json(
        await createSession(
          s,
          tx,
          row.uid,
          JSON.stringify([b.clientId, d.machineId ?? null, b.localProfileId]),
          b.machineLabel,
          undefined,
          undefined,
          d
        )
      )
    })
  })
}
