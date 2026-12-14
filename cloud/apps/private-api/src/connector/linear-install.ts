import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import {
  audit,
  digest,
  locked,
  minute,
  one,
  open,
  requireThat,
  seal,
  text,
  type App,
  type DB,
  type Service
} from '../core.js'
import { linear, nonce, ProviderFailure, request } from './platforms.js'
import { saveBinding } from './platform-store.js'

export const linearSchema = [
  `CREATE TABLE IF NOT EXISTS cn_linear_flow (state_hash TEXT PRIMARY KEY,scope TEXT NOT NULL,browser TEXT NOT NULL,expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS cn_linear_apps (scope TEXT PRIMARY KEY,actor TEXT NOT NULL,grant_data TEXT NOT NULL,expires BIGINT NOT NULL,lease TEXT,lease_until BIGINT NOT NULL)`
]
const cookie = '__Host-linear-app'
const callback = (s: Service) => s.origins.connector + '/oauth/linear/app/callback'
function scope(s: Service) {
  const cfg = s.providers.linear!
  return digest(JSON.stringify(['linear-app', cfg.orgId, cfg.workspaceId, cfg.clientId]))
}
const credential = z.string().min(1).max(8192)
const grantSchema = z.object({
  access_token: credential,
  refresh_token: credential,
  expires_in: z.number().int().positive()
})
export async function revokeLinear(s: Service, tx: DB) {
  const key = scope(s)
  await tx.query(
    `INSERT INTO cn_linear_apps(scope,actor,grant_data,expires,lease_until) VALUES(?,'','',0,0)
    ON CONFLICT(scope) DO UPDATE SET actor='',grant_data='',expires=0,lease=NULL,lease_until=0`,
    [key]
  )
  await tx.query('DELETE FROM cn_linear_flow WHERE scope=?', [key])
}
async function exchange(s: Service, values: Record<string, string>) {
  const { clientId, clientSecret } = s.providers.linear!
  const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...values })
  const response = await request(s, 'https://api.linear.app/oauth/token', { method: 'POST', body })
  return grantSchema.parse(response)
}
export async function linearActor(s: Service, tx: DB) {
  const cfg = s.providers.linear!
  const row = await one(tx, 'SELECT actor,expires FROM cn_linear_apps WHERE scope=?', scope(s))
  if (row) return Number(row.expires) > 0 ? String(row.actor) : null
  return cfg.actorToken ? cfg.actorId : null
}
export async function linearToken(s: Service) {
  const key = scope(s),
    lease = nonce()
  const current = await locked(s.db, async (tx) => {
    const row = await one(tx, 'SELECT * FROM cn_linear_apps WHERE scope=?', key)
    if (!row) {
      const token = s.providers.linear!.actorToken
      requireThat(token, 409, 'not_installed')
      return { token }
    }
    requireThat(Number(row.expires) > 0, 409, 'not_installed')
    const grant = grantSchema.parse(JSON.parse(open(s, key, row.grant_data)))
    if (Number(row.expires) > Date.now() + minute) return { token: grant.access_token }
    if (Number(row.lease_until) > Date.now()) throw new ProviderFailure(429, 2)
    await tx.query('UPDATE cn_linear_apps SET lease=?,lease_until=? WHERE scope=?', [
      lease,
      Date.now() + minute,
      key
    ])
    return { refresh: grant.refresh_token }
  })
  if (current.token) return current.token
  try {
    const grant = await exchange(s, {
      grant_type: 'refresh_token',
      refresh_token: current.refresh!
    })
    return await locked(s.db, async (tx) => {
      requireThat(
        await one(tx, 'SELECT 1 FROM cn_linear_apps WHERE scope=? AND lease=?', key, lease),
        409,
        'installation_changed'
      )
      await tx.query(
        'UPDATE cn_linear_apps SET grant_data=?,expires=?,lease=NULL,lease_until=0 WHERE scope=? AND lease=?',
        [seal(s, key, JSON.stringify(grant)), Date.now() + grant.expires_in * 1000, key, lease]
      )
      return grant.access_token
    })
  } catch (error) {
    if (error instanceof ProviderFailure && [400, 401, 403].includes(error.status)) {
      await s.db.query(
        "UPDATE cn_linear_apps SET grant_data='',expires=0,lease=NULL,lease_until=0 WHERE scope=? AND lease=?",
        [key, lease]
      )
      throw error
    }
    throw new ProviderFailure(429, 60)
  }
}
export function linearInstallRoutes(app: App, s: Service) {
  app.get('/oauth/linear/app/install', async (c) => {
    const cfg = s.providers.linear
    requireThat(cfg, 404, 'app_unconfigured')
    const state = nonce(),
      binding = nonce()
    await s.db.query(
      'INSERT INTO cn_linear_flow(state_hash,scope,browser,expires) VALUES(?,?,?,?)',
      [digest(state), scope(s), digest(binding), Date.now() + 10 * minute]
    )
    setCookie(c, cookie, binding, {
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'Lax',
      maxAge: 600
    })
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: callback(s),
      actor: 'app',
      scope: 'read,write',
      response_type: 'code',
      state
    })
    return c.redirect('https://linear.app/oauth/authorize?' + params, 303)
  })
  app.get('/oauth/linear/app/callback', async (c) => {
    const cfg = s.providers.linear
    requireThat(cfg, 404, 'app_unconfigured')
    const key = scope(s),
      state = digest(text.parse(c.req.query('state'))),
      binding = digest(text.parse(getCookie(c, cookie)))
    const code = z.string().min(1).max(4096).parse(c.req.query('code'))
    const pending = nonce()
    await locked(s.db, async (tx) => {
      requireThat(
        await one(
          tx,
          'SELECT 1 FROM cn_linear_flow WHERE state_hash=? AND scope=? AND browser=? AND expires>?',
          state,
          key,
          binding,
          Date.now()
        ),
        410,
        'expired'
      )
      await tx.query('UPDATE cn_linear_flow SET browser=? WHERE state_hash=?', [pending, state])
    })
    deleteCookie(c, cookie, { path: '/', secure: true })
    const grant = await exchange(s, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: callback(s)
    })
    const { viewer } = await linear(
      s,
      grant.access_token,
      'query { viewer { id app organization { id } } }'
    )
    requireThat(
      viewer?.app === true && viewer.organization?.id === cfg.workspaceId,
      403,
      'wrong_workspace'
    )
    const actor = text.parse(viewer.id)
    requireThat(!cfg.actorId || actor === cfg.actorId, 403, 'wrong_actor')
    await locked(s.db, async (tx) => {
      requireThat(
        await one(
          tx,
          'SELECT 1 FROM cn_linear_flow WHERE state_hash=? AND scope=? AND browser=? AND expires>?',
          state,
          key,
          pending,
          Date.now()
        ),
        410,
        'expired'
      )
      await tx.query('DELETE FROM cn_linear_flow WHERE scope=?', [key])
      await tx.query(
        `INSERT INTO cn_linear_apps(scope,actor,grant_data,expires,lease_until) VALUES(?,?,?,?,0)
        ON CONFLICT(scope) DO UPDATE SET actor=excluded.actor,grant_data=excluded.grant_data,expires=excluded.expires,lease=NULL,lease_until=0`,
        [key, actor, seal(s, key, JSON.stringify(grant)), Date.now() + grant.expires_in * 1000]
      )
      const accounts = await tx.query(
        `SELECT l.lid,l.title FROM cn_links l LEFT JOIN cn_installs i ON i.lid=l.lid AND i.workspace=l.workspace WHERE l.oid=? AND l.source='linear' AND l.workspace=? AND i.iid IS NULL`,
        [cfg.orgId, cfg.workspaceId]
      )
      for (const account of accounts)
        await saveBinding(s, tx, String(account.lid), {
          source: 'linear',
          workspace: cfg.workspaceId,
          name: String(account.title),
          botUser: actor
        })
      await audit(tx, actor, 'install_linear', cfg.workspaceId)
    })
    return c.text('Linear 应用安装成功，请返回 Orca。')
  })
}
