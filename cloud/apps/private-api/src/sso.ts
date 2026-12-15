import { readFileSync, existsSync } from 'node:fs'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { z } from 'zod'
import {
  audit,
  digest,
  email,
  id,
  locked,
  minute,
  one,
  open,
  requireThat,
  seal,
  text,
  type App,
  type Service
} from './core.js'
import { browser, webLogin } from './web.js'

const https = z.url({ protocol: /^https$/ }).refine((raw) => {
  const url = new URL(raw)
  return (
    !url.username &&
    !url.password &&
    !url.hash &&
    !url.search &&
    !/(^|\.)(orca|onorca)\.dev\.?$/.test(url.hostname)
  )
})
const provider = z.object({
  issuer: https,
  orgId: text,
  domain: z.string().regex(/^[a-z0-9.-]+$/),
  clientId: text,
  secret: z.string().min(1),
  authorization: https,
  token: https,
  jwks: https
})
export type Provider = z.infer<typeof provider>
export function providers(path: string) {
  if (!existsSync(path)) return []
  const entries = z
    .array(provider)
    .max(64)
    .parse(JSON.parse(readFileSync(path, 'utf8')))
  if (new Set(entries.map((p) => p.domain)).size !== entries.length)
    throw new Error('duplicate_sso_domain')
  return entries
}
const cookie = '__Host-orca-oidc'
const callback = '/v1/web/sso/callback'
export function ssoRoutes(app: App, s: Service) {
  const byDomain = new Map(
    s.oidc.map((p) => [p.domain, { ...p, keys: createRemoteJWKSet(new URL(p.jwks)) }])
  )
  app.get('/v1/web/sso/start', async (c) => {
    const p = byDomain.get(c.req.query('domain') ?? '')
    requireThat(p, 404, 'sso_unavailable')
    const rid = c.req.query('request') ?? ''
    requireThat(!rid || /^[\w-]{32}$/.test(rid), 400, 'invalid_request')
    const state = id(),
      nonce = id(),
      verifier = id() + id(),
      binding = id()
    const uid = c.req.query('link') === 'yes' ? (await browser(s.db, c, true)).uid : null
    const payload = seal(
      s,
      state,
      JSON.stringify({
        rid,
        nonce,
        verifier,
        domain: p.domain,
        uid,
        issuer: p.issuer,
        client: p.clientId,
        org: p.orgId
      })
    )
    await s.db.query('INSERT INTO sso_requests(digest,payload,expires) VALUES(?,?,?)', [
      digest(state + binding),
      payload,
      Date.now() + 5 * minute
    ])
    setCookie(c, cookie, binding, {
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 300
    })
    const url = new URL(p.authorization)
    url.search = new URLSearchParams({
      client_id: p.clientId,
      scope: 'openid email',
      nonce,
      state,
      redirect_uri: s.issuer + callback,
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: digest(verifier)
    }).toString()
    return c.redirect(url.href, 303)
  })
  app.get(callback, async (c) => {
    const state = text.parse(c.req.query('state')),
      binding = getCookie(c, cookie)
    const code = z.string().min(1).max(4096).parse(c.req.query('code'))
    requireThat(binding && /^[\w-]{32}$/.test(state), 400, 'sso_failed')
    deleteCookie(c, cookie, { path: '/', secure: true })
    const row = await locked(s.db, async (tx) => {
      const key = digest(state + binding)
      const saved = await one(
        tx,
        'SELECT payload FROM sso_requests WHERE digest=? AND expires>?',
        key,
        Date.now()
      )
      await tx.query('DELETE FROM sso_requests WHERE digest=?', [key])
      return saved
    })
    requireThat(row, 410, 'sso_failed')
    const flow = JSON.parse(open(s, state, row.payload)),
      p = byDomain.get(flow.domain)
    requireThat(
      p && flow.issuer === p.issuer && flow.client === p.clientId && flow.org === p.orgId,
      403,
      'sso_failed'
    )
    const response = await fetch(p.token, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: p.clientId,
        client_secret: p.secret,
        code,
        redirect_uri: s.issuer + callback,
        code_verifier: flow.verifier
      })
    })
    requireThat(response.ok, 403, 'sso_failed')
    const token = z
      .object({ id_token: z.string().max(32768) })
      .parse(await response.json()).id_token
    const result = await jwtVerify(token, p.keys, {
      algorithms: ['RS256', 'ES256'],
      issuer: p.issuer,
      audience: p.clientId,
      maxTokenAge: '5m',
      requiredClaims: ['exp', 'sub', 'iat']
    }).catch(() => null)
    const claims = result?.payload
    requireThat(
      claims && claims.nonce === flow.nonce && claims.email_verified === true,
      403,
      'sso_failed'
    )
    if (claims.azp !== undefined || (Array.isArray(claims.aud) && claims.aud.length > 1))
      requireThat(claims.azp === p.clientId, 403, 'sso_failed')
    const address = email.parse(claims.email),
      subject = text.parse(claims.sub)
    requireThat(address.endsWith('@' + p.domain), 403, 'sso_failed')
    return locked(s.db, async (tx) => {
      const user = await one(
        tx,
        'SELECT a.uid FROM accounts a JOIN members m ON m.uid=a.uid WHERE m.oid=? AND a.email=? AND a.disabled=0 AND a.admin=0 AND a.mfa IS NULL',
        p.orgId,
        address
      )
      requireThat(user, 403, 'sso_failed')
      if (flow.uid) {
        requireThat(
          flow.uid === user.uid && (await browser(tx, c, true)).uid === user.uid,
          403,
          'sso_failed'
        )
        await tx.query(
          'INSERT INTO sso_bindings(uid,oid,issuer,subject) VALUES(?,?,?,?) ON CONFLICT DO NOTHING',
          [user.uid, p.orgId, p.issuer, subject]
        )
      }
      requireThat(
        await one(
          tx,
          'SELECT uid FROM sso_bindings WHERE uid=? AND issuer=? AND subject=? AND oid=?',
          user.uid,
          p.issuer,
          subject,
          p.orgId
        ),
        403,
        'sso_not_linked'
      )
      await audit(tx, user.uid, flow.uid ? 'sso_link' : 'sso_login', p.orgId)
      await webLogin(tx, c, user.uid)
      return c.redirect(
        flow.rid ? '/device?request=' + encodeURIComponent(flow.rid) : '/console',
        303
      )
    })
  })
  app.post('/v1/web/sso/unlink', async (c) =>
    locked(s.db, async (tx) => {
      const user = await browser(tx, c, true)
      await tx.query('DELETE FROM sso_bindings WHERE uid=?', [user.uid])
      await audit(tx, user.uid, 'sso_unlink', user.uid)
      return c.json({ ok: true })
    })
  )
}
