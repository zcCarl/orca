import { shareAdminRoutes } from './sharing/management.js'
import { observeAuthentication } from './auth-observations.js'
import { distributionPath, distributionRoutes } from './distribution.js'
import { projectRoutes } from './projects.js'
import { reconciliationRoutes } from './connector/reconciliation.js'
import { supportRoutes } from './support.js'
import { connectorRoutes } from './connector/routes.js'
import { artifacts } from './sharing/artifacts.js'
import { uploads } from './sharing/uploads.js'
import { packageRoutes } from './sharing/packages.js'
import { pushRoutes } from './push.js'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { minute, Rejection, type Service } from './core.js'
import { ssoRoutes } from './sso.js'
import { sessionRoutes } from './sessions.js'
import { authorizationRoutes } from './authorization.js'
import { webRoutes } from './web.js'
import { teamRoutes } from './teams.js'

export function privateApi(s: Service) {
  const app = new Hono()
  const attempts = new Map<string, { start: number; requests: number }>()
  app.onError((err, c) => {
    if (err instanceof Rejection) {
      if (err.message === 'host_proof_stale')
        return c.json({ error: err.message, serverTime: Date.now() }, 403)
      if (err.status === 429) c.header('retry-after', '60')
      return c.json({ error: err.message, code: err.message }, err.status)
    }
    if (
      err instanceof z.ZodError ||
      err instanceof SyntaxError ||
      (err instanceof TypeError && err.message === 'Invalid URL')
    )
      return c.json({ error: 'invalid_request' }, 400)
    console.error(
      'private_api_failure',
      err.name,
      process.env.PRIVATE_TEST_TRACE === 'yes' && process.env.NODE_ENV !== 'production'
        ? err.stack?.split('\n').slice(1, 9)
        : ''
    )
    return c.json({ error: 'internal_error' }, 500)
  })
  observeAuthentication(app, s.db)
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store')
    c.header('referrer-policy', 'no-referrer')
    c.header('x-content-type-options', 'nosniff')
    c.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'")
    const path = c.req.path
    const connect = /^\/(?:v1\/(?:connector|shares)|hooks|events|oauth)\//.test(path)
    if (
      process.env.NODE_ENV === 'production' &&
      path !== '/ready' &&
      path !== '/.well-known/jwks.json'
    ) {
      const purpose = distributionPath(path)
        ? 'distribution'
        : path === '/jwks' ||
            path === '/.well-known/openid-configuration' ||
            path === '/v1/project/verify'
          ? 'projectOidc'
          : connect
            ? 'connector'
            : path.startsWith('/content/')
              ? 'content'
              : /^\/(?:v1\/(?:artifacts|skill-|bot-)|a\/|skills\/|bots\/)/.test(path)
                ? 'share'
                : 'auth'
      if (c.req.header('host') !== new URL(s.origins[purpose]!).host) return c.notFound()
    }
    const feedback = path === '/v1/feedback'
    const bundle = path === '/v1/diagnostics/upload'
    const support =
      feedback ||
      bundle ||
      path.startsWith('/v1/diagnostics/') ||
      path.startsWith('/diagnostics/delete/') ||
      path === '/v1/telemetry'
    const transfer = path.startsWith('/v1/skill-packages/transfer/')
    if (
      ['POST', 'PUT', 'PATCH'].includes(c.req.method) &&
      !transfer &&
      !path.startsWith('/hooks/') &&
      !path.startsWith('/events/')
    ) {
      if (c.req.path.startsWith('/v1/web/') && c.req.header('origin') !== s.issuer)
        return c.json({ error: 'invalid_origin' }, 403)
      const mime = c.req.header('content-type')?.split(';')[0]?.trim()
      if (
        bundle
          ? mime !== 'application/x-ndjson'
          : mime !== 'application/json' && !(feedback && mime === 'multipart/form-data')
      )
        return c.json({ error: 'json_required' }, 415)
    }
    // Only Caddy may reach the HTTP listener. It overwrites the source, not appends to it.
    const expensive = /^\/v1\/web\/(login|accept|reset|invitation)$/.test(c.req.path)
    if (
      path === '/v1/desktop/project/identity' ||
      support ||
      expensive ||
      c.req.path.endsWith('/authorize') ||
      c.req.path.startsWith('/v1/web/sso/') ||
      c.req.path === '/v1/server-sign-in/requests'
    ) {
      const key =
        (support ? 'support:' + path.split('/')[2] + ':' : expensive ? 'password:' : 'start:') +
        (c.req.header('x-private-source') ?? 'local')
      const now = Date.now()
      if (attempts.size >= 8192)
        for (const [k, row] of attempts) if (now - row.start > minute) attempts.delete(k)
      let limit = attempts.get(key)
      if (!limit || now - limit.start >= minute) {
        if (attempts.size >= 8192) return c.json({ error: 'busy' }, 429)
        attempts.set(key, (limit = { start: now, requests: 0 }))
      }
      if (++limit.requests > (feedback || bundle ? 8 : expensive ? 12 : 60)) {
        c.header('retry-after', '60')
        return c.json({ error: 'rate_limited' }, 429)
      }
    }
    if (
      c.req.method === 'DELETE' &&
      !c.req.header('transfer-encoding') &&
      !Number(c.req.header('content-length'))
    )
      return next()
    const maxSize = feedback
      ? 5 * 1024 * 1024
      : bundle
        ? 4 * 1024 * 1024
        : connect && path.endsWith('/avatar')
          ? 3 * 1024 * 1024
          : connect
            ? 1024 * 1024
            : transfer
              ? 41 * 1024 * 1024
              : path.startsWith('/v1/artifacts')
                ? 11 * 1024 * 1024
                : 32 * 1024
    return bodyLimit({ maxSize, onError: (c) => c.json({ error: 'request_too_large' }, 413) })(
      c,
      next
    )
  })
  app.get('/ready', async (c) => {
    await s.db.query('SELECT 1')
    return c.json({ ok: true, distribution: s.distributionState })
  })
  app.get('/.well-known/jwks.json', (c) => c.json(s.keys.jwks))
  app.get('/.well-known/orca-instance.json', (c) =>
    c.body(s.manifest, 200, { 'content-type': 'application/json' })
  )
  app.get('/v1/web/config', (c) =>
    c.json({ instance: s.instance, sso: s.oidc.map((p) => p.domain) })
  )
  distributionRoutes(app, s)
  projectRoutes(app, s)
  reconciliationRoutes(app, s)
  supportRoutes(app, s)
  connectorRoutes(app, s)
  artifacts(app, s)
  uploads(app, s)
  packageRoutes(app, s)
  shareAdminRoutes(app, s)
  pushRoutes(app, s)
  ssoRoutes(app, s)
  sessionRoutes(app, s)
  authorizationRoutes(app, s)
  webRoutes(app, s)
  teamRoutes(app, s)
  return app
}
