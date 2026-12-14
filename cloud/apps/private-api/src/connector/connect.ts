import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { z } from 'zod'
import {
  ConnectorConnectRedeemRequestSchema,
  ConnectorConnectRedeemSchema,
  ConnectorConnectStartRequestSchema,
  ConnectorBotSlackAppRequestSchema,
  CONNECTOR_CONNECT_LOOPBACK_PATH,
  GITHUB_LOGIN_PATTERN,
  type ConnectorHelloRequest
} from '@orca-cloud/connector-contract'
import {
  audit,
  digest,
  id,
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
import { connector, type Principal } from './identity.js'
import { checkHost } from './queue.js'
import { saveBinding, saveLink } from './platform-store.js'
import { linearInstallRoutes, linearActor } from './linear-install.js'
import {
  authorization,
  slackTeams,
  exchange,
  nonce,
  sourceSchema,
  type Mode,
  type Source,
  type TripResult
} from './platforms.js'

async function start(
  s: Service,
  tx: DB,
  p: Principal,
  source: Source,
  mode: Mode,
  data: unknown,
  bot?: string,
  installTeam?: string
) {
  const provider = s.providers[source]
  requireThat(provider && provider.orgId === p.oid, 503, 'app_unconfigured')
  const params = ConnectorConnectStartRequestSchema.parse(data)
  requireThat(!params.addAccess || source === 'github', 400, 'invalid_add_access')
  requireThat(
    !params.addAccess?.workspace || GITHUB_LOGIN_PATTERN.test(params.addAccess.workspace),
    400,
    'invalid_workspace'
  )
  requireThat(!params.loginKey || source === 'linear', 400, 'invalid_login_key')
  const ticket = nonce(),
    expiresAt = Date.now() + 10 * minute
  await tx.query('DELETE FROM cn_trips WHERE uid=? AND oid=? AND source=? AND mode=?', [
    p.uid,
    p.oid,
    source,
    mode
  ])
  await tx.query(
    'INSERT INTO cn_trips(state_hash,uid,oid,sid,host,source,mode,bot,params,expires) VALUES(?,?,?,?,?,?,?,?,?,?)',
    [
      digest(ticket),
      p.uid,
      p.oid,
      p.sid,
      p.host,
      source,
      mode,
      bot ?? null,
      JSON.stringify(installTeam ? { ...params, installTeam } : params),
      expiresAt
    ]
  )
  return { authorizeUrl: `${s.origins.connector}/oauth/${source}/start?t=${ticket}`, expiresAt }
}
const secret = z.string().regex(/^[\w-]{43}$/)
export function connectRoutes(app: App, s: Service) {
  linearInstallRoutes(app, s)
  app.post('/v1/connector/:source/connect', async (c) =>
    locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        source = sourceSchema.parse(c.req.param('source'))
      return c.json(await start(s, tx, p, source, 'connect', await c.req.json()))
    })
  )
  app.post('/v1/connector/bots/:bot/slack/apps', async (c) =>
    locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        bot = text.parse(c.req.param('bot'))
      const { teamId } = ConnectorBotSlackAppRequestSchema.parse(await c.req.json())
      const hello: ConnectorHelloRequest = JSON.parse(String((await checkHost(tx, p)).hello))
      requireThat(
        hello.bots?.some((b) => b.id === bot),
        404,
        'unknown_bot'
      )
      requireThat(slackTeams(s).includes(teamId), 409, 'wrong_workspace')
      requireThat(
        await one(
          tx,
          "SELECT lid FROM cn_links WHERE oid=? AND uid=? AND source='slack' AND workspace=?",
          p.oid,
          p.uid,
          teamId
        ),
        403,
        'not_linked'
      )
      return c.json({
        appId: s.providers.slack!.appId,
        ...(await start(s, tx, p, 'slack', 'install', { v: 1 }, bot, teamId))
      })
    })
  )
  app.post('/v1/connector/discord/install', async (c) =>
    locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        cfg = s.providers.discord
      requireThat(cfg && cfg.orgId === p.oid, 403, 'discord_not_allowed')
      const query = new URLSearchParams({
        client_id: cfg.clientId,
        scope: 'bot applications.commands',
        permissions: '3072'
      })
      return c.json({
        authorizeUrl: `https://discord.com/oauth2/authorize?${query}`,
        expiresAt: Date.now() + 10 * minute
      })
    })
  )
  app.get('/oauth/:source/start', async (c) => {
    const source = sourceSchema.parse(c.req.param('source')),
      key = digest(secret.parse(c.req.query('t'))),
      binding = nonce(),
      state = nonce()
    const flow = await locked(s.db, async (tx) => {
      const trip = await one(
        tx,
        'SELECT * FROM cn_trips WHERE state_hash=? AND source=? AND browser IS NULL AND expires>?',
        key,
        source,
        Date.now()
      )
      requireThat(trip && trip.oid === s.providers[source]?.orgId, 410, 'expired')
      await tx.query('UPDATE cn_trips SET state_hash=?,browser=? WHERE state_hash=?', [
        digest(state),
        digest(binding),
        key
      ])
      return trip
    })
    setCookie(c, '__Host-connect-' + source, binding, {
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'Lax',
      maxAge: 600
    })
    return c.redirect(
      authorization(s, source, state, JSON.parse(String(flow.params)), flow.mode as Mode),
      303
    )
  })
  app.get('/oauth/:source/callback', async (c) => {
    const source = sourceSchema.parse(c.req.param('source')),
      state = digest(secret.parse(c.req.query('state'))),
      cookie = '__Host-connect-' + source
    const binding = digest(secret.parse(getCookie(c, cookie))),
      code = z.string().min(1).max(4096).parse(c.req.query('code'))
    const trip = await locked(s.db, async (tx) => {
      const flow = await one(
        tx,
        'SELECT * FROM cn_trips WHERE state_hash=? AND source=? AND browser=? AND expires>?',
        state,
        source,
        binding,
        Date.now()
      )
      requireThat(flow && s.providers[source]?.orgId === flow.oid, 410, 'expired')
      await tx.query('UPDATE cn_trips SET browser=? WHERE state_hash=?', [id(), state])
      return flow
    })
    const params = ConnectorConnectStartRequestSchema.parse(JSON.parse(String(trip.params)))
    const data = await exchange(s, source, code, params, trip.mode as Mode)
    ConnectorConnectRedeemSchema.parse(data)
    const result = nonce()
    const installRedirect = await locked(s.db, async (tx) => {
      const live = await one(
        tx,
        `SELECT t.* FROM cn_trips t JOIN sessions ss ON ss.sid=t.sid JOIN profiles p ON p.pid=ss.pid AND p.oid=t.oid JOIN members m ON m.uid=t.uid AND m.oid=t.oid WHERE t.state_hash=? AND t.expires>? AND ss.until_ms>?`,
        state,
        Date.now(),
        Date.now()
      )
      requireThat(live, 410, 'expired')
      if (source === 'github' && params.addAccess) {
        const requested = params.addAccess.workspace?.toLowerCase()
        const matches = data.bindings.filter(
          (b) => !requested || b.accountLogin?.toLowerCase() === requested
        )
        if (trip.proof) {
          const originalUser = open(s, 'github-install:' + state, trip.proof)
          requireThat(originalUser === data.identity.userId, 403, 'wrong_account')
          const installed = c.req.query('installation_id')
          requireThat(
            matches.some((b) => installed === undefined || b.workspace === installed),
            403,
            'installation_not_accessible'
          )
        } else if (!requested || !matches.length) {
          const nextState = nonce(),
            nextHash = digest(nextState),
            browser = nonce()
          await tx.query('UPDATE cn_trips SET state_hash=?,browser=?,proof=? WHERE state_hash=?', [
            nextHash,
            digest(browser),
            seal(s, 'github-install:' + nextHash, data.identity.userId),
            state
          ])
          const url = new URL(
            `https://github.com/apps/${s.providers.github!.slug}/installations/new`
          )
          url.searchParams.set('state', nextState)
          return { url: url.href, browser }
        }
      }
      if (trip.mode === 'install') {
        requireThat(
          source === 'slack' && data.workspaceId === JSON.parse(String(trip.params)).installTeam,
          403,
          'wrong_workspace'
        )
        const link = await one(
          tx,
          `SELECT * FROM cn_links WHERE uid=? AND oid=? AND source='slack' AND person=? AND workspace=?`,
          trip.uid,
          trip.oid,
          data.identity.userId,
          data.workspaceId
        )
        requireThat(link, 403, 'wrong_account')
        const machine = await one(
          tx,
          'SELECT * FROM cn_hosts WHERE host=? AND sid=?',
          trip.host,
          trip.sid
        )
        requireThat(machine, 409, 'hello_required')
        await saveBinding(
          s,
          tx,
          String(link.lid),
          data.bindings[0]!,
          { host: String(trip.host) },
          String(trip.bot)
        )
        await tx.query('DELETE FROM cn_trips WHERE state_hash=?', [state])
        await audit(tx, trip.uid, 'install_slack', trip.bot)
        return
      }
      await tx.query('UPDATE cn_trips SET result_hash=?,proof=?,expires=? WHERE state_hash=?', [
        digest(result),
        seal(s, state, JSON.stringify(data)),
        Date.now() + 3 * minute,
        state
      ])
    })
    if (installRedirect) {
      setCookie(c, cookie, installRedirect.browser, {
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'Lax',
        maxAge: 600
      })
      return c.redirect(installRedirect.url, 303)
    }
    deleteCookie(c, cookie, { path: '/', secure: true })
    if (trip.mode === 'install') return c.text('安装成功，请返回 Orca。')
    if (params.loopbackPort)
      return c.redirect(
        `http://127.0.0.1:${params.loopbackPort}${CONNECTOR_CONNECT_LOOPBACK_PATH}?r=${result}&n=${params.loopbackNonce}`,
        303
      )
    return c.html(
      `<!doctype html><meta charset="utf-8"><title>Orca</title><a href="orca-${s.namespace}://${source}/link?t=${result}">返回 Orca</a>`
    )
  })
  app.post('/v1/connector/:source/connect/redeem', async (c) =>
    locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        source = sourceSchema.parse(c.req.param('source'))
      const { result } = ConnectorConnectRedeemRequestSchema.parse(await c.req.json())
      const row = await one(
        tx,
        'SELECT * FROM cn_trips WHERE source=? AND result_hash=? AND expires>?',
        source,
        digest(result),
        Date.now()
      )
      requireThat(row, 410, 'expired')
      requireThat(
        row.uid === p.uid &&
          row.host === p.host &&
          row.sid === p.sid &&
          p.oid === s.providers[source]?.orgId,
        403,
        'wrong_account'
      )
      const proof: TripResult = JSON.parse(open(s, String(row.state_hash), row.proof))
      if (source === 'linear') {
        requireThat(proof.workspaceId === s.providers.linear!.workspaceId, 403, 'wrong_workspace')
        const actor = await linearActor(s, tx)
        proof.install = actor ? 'installed' : 'needs_admin'
        proof.bindings = actor
          ? [{ source, workspace: proof.workspaceId, name: proof.workspace!.name, botUser: actor }]
          : []
      }
      await saveLink(s, tx, p, proof)
      await tx.query('DELETE FROM cn_trips WHERE state_hash=?', [row.state_hash])
      return c.json(ConnectorConnectRedeemSchema.parse(proof))
    })
  )
}
