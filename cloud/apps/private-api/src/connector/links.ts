import { z } from 'zod'
import {
  ConnectorBotAvatarRequestSchema,
  ConnectorDiscordDefaultBotRequestSchema,
  GITHUB_LOGIN_PATTERN,
  ConnectorAccessRequestRedeemSchema,
  ConnectorAccessRequestDecisionSchema,
  type ConnectorHelloRequest
} from '@orca-cloud/connector-contract'
import {
  audit,
  digest,
  locked,
  one,
  requireThat,
  text,
  type App,
  type Service,
  type DB
} from '../core.js'
import { connector, type Principal } from './identity.js'
import { checkHost } from './queue.js'
import { clearInstall, installed, readBinding, unlink } from './platform-store.js'
import {
  request,
  gh,
  discord,
  linear,
  sourceSchema,
  auth,
  slackTeams,
  type Source
} from './platforms.js'
import { linearActor, linearToken } from './linear-install.js'
import { discordGuildRoutes, discordGuildViews } from './discord-guilds.js'

const base = '/v1/connector/'
const own = (tx: DB, p: Principal, source: Source) =>
  tx.query(
    `${installed} AND l.uid=? AND l.oid=? AND l.source=? ORDER BY CASE WHEN i.source='slack' THEN i.joined ELSE l.created END,l.created,i.iid`,
    [p.uid, p.oid, source]
  )
const links = (tx: DB, p: Principal) =>
  tx.query('SELECT * FROM cn_links WHERE uid=? AND oid=? ORDER BY created', [p.uid, p.oid])
async function knownBot(tx: DB, p: Principal, bot: string) {
  const machine = await checkHost(tx, p)
  const hello: ConnectorHelloRequest = JSON.parse(String(machine.hello))
  requireThat(
    hello.bots?.some((b) => b.id === bot),
    404,
    'unknown_bot'
  )
}
export function linkRoutes(app: App, s: Service) {
  app.get(base + 'links', async (c) => {
    const p = await connector(s.db, c),
      rows = await links(s.db, p)
    return c.json({
      links: rows.map((r) => ({
        source: r.source,
        workspaceId: r.workspace,
        workspaceName: r.title,
        userId: r.person,
        name: r.source === 'github' ? r.handle : r.name,
        linkedAt: Number(r.created)
      }))
    })
  })
  for (const route of [
    'links/:source/:workspace/:person',
    'github/link',
    'linear/workspaces/:workspace'
  ])
    app.delete(base + route, async (c) =>
      locked(s.db, async (tx) => {
        const p = await connector(tx, c),
          source = sourceSchema.parse(c.req.param('source') ?? route.split('/')[0])
        const person = c.req.param('person') ?? c.req.query('userId'),
          workspace = c.req.param('workspace')
        const items = (await links(tx, p)).filter(
          (l) =>
            l.source === source &&
            (!workspace || workspace === l.workspace) &&
            (!person || person === l.person)
        )
        requireThat(items.length, 404, 'not_linked')
        for (const link of items) await unlink(tx, link)
        return c.body(null, 204)
      })
    )
  app.get(base + ':source/state', async (c) => {
    const p = await connector(s.db, c),
      source = sourceSchema.parse(c.req.param('source'))
    requireThat(s.providers[source]?.orgId === p.oid, 404, 'not_installed')
    const accounts = (await links(s.db, p)).filter((l) => l.source === source)
    const items = await own(s.db, p, source)
    if (source === 'github') {
      const first = accounts[0]
      return c.json({
        installUrl: `https://github.com/apps/${s.providers.github!.slug}/installations/new`,
        account: first ? { userId: first.person, login: first.handle } : null,
        installations: items.map((r) => ({
          installationId: r.workspace,
          accountLogin: r.name,
          repositories: readBinding(s, r).repos ?? null
        })),
        defaultBotId: items[0]?.bot ?? null
      })
    }
    if (source === 'linear') {
      const actor = await linearActor(s, s.db)
      return c.json({
        installUrl: `${s.origins.connector}/oauth/linear/app/install`,
        workspaces: accounts.map((r) => ({
          workspaceId: r.workspace,
          name: r.title,
          urlKey: r.slug,
          installed:
            !!actor &&
            r.workspace === s.providers.linear!.workspaceId &&
            items.some((i) => i.lid === r.lid),
          userId: r.person,
          userName: r.name,
          defaultBotId: items.find((i) => i.lid === r.lid)?.bot ?? null
        }))
      })
    }
    if (source === 'discord') {
      const dm = items.filter(
        (r) => r.workspace === 'discord.com' && r.bot_user === s.providers.discord?.clientId
      )
      return c.json({
        allowed: true,
        canInstall: true,
        accounts: dm.map((r) => ({
          userId: r.person,
          username: r.handle,
          displayName: r.username,
          defaultBotId: r.bot
        })),
        defaultBotId: dm[0]?.bot ?? null,
        guilds: discordGuildViews(s, items).filter((guild) => guild.joined)
      })
    }
    return c.notFound()
  })
  for (const route of [
    'github/default-bot',
    'linear/workspaces/:workspace/default-bot',
    'discord/default-bot',
    'discord/guilds/:workspace/default-bot'
  ])
    app.put(base + route, async (c) =>
      locked(s.db, async (tx) => {
        const p = await connector(tx, c),
          source = sourceSchema.parse(route.split('/')[0])
        const schema =
          source === 'discord'
            ? ConnectorDiscordDefaultBotRequestSchema
            : z.object({ v: z.literal(1), botId: text.nullable(), userId: text.optional() })
        const { botId, userId } = schema.parse(await c.req.json())
        if (source === 'discord') {
          const cfg = s.providers.discord
          const guild = c.req.param('workspace')
          requireThat(
            cfg && cfg.orgId === p.oid && (!guild || cfg.guilds.includes(guild)),
            403,
            'discord_not_allowed'
          )
        }
        if (botId) await knownBot(tx, p, botId)
        const workspace = c.req.param('workspace') ?? (source === 'discord' ? 'discord.com' : null)
        const items = (await own(tx, p, source)).filter(
          (r) =>
            r.joined &&
            (source !== 'discord' || r.bot_user === s.providers.discord?.clientId) &&
            (!userId || r.person === userId) &&
            (!workspace || r.workspace === workspace)
        )
        requireThat(items.length, 404, 'not_installed')
        for (const item of items) {
          if (item.bot !== botId || item.host !== p.host) await clearInstall(tx, item.iid, false)
          await tx.query('UPDATE cn_installs SET bot=?,host=? WHERE iid=?', [
            botId,
            botId ? p.host : null,
            item.iid
          ])
        }
        await audit(tx, p.uid, 'route_' + source, botId ?? 'none')
        return c.body(null, 204)
      })
    )
  discordGuildRoutes(app, s)
  const slack = base + 'bots/:bot/slack'
  app.on(['GET', 'DELETE'], slack, async (c) =>
    locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        team = c.req.query('team')
      const items = (await own(tx, p, 'slack')).filter(
        (r) => r.bot === c.req.param('bot') && (!team || team === r.workspace)
      )
      if (c.req.method === 'DELETE') {
        for (const item of items) await clearInstall(tx, item.iid)
        return c.body(null, 204)
      }
      const teams = items
        .filter(
          (r) => s.providers.slack?.orgId === p.oid && slackTeams(s).includes(String(r.workspace))
        )
        .map((r) => ({
          state: 'installed',
          teamId: r.workspace,
          appId: s.providers.slack?.appId,
          botUserId: r.bot_user,
          installerUserId: r.person,
          teamName: r.name,
          installerName: r.username
        }))
      return c.json({ ...(teams[0] ?? { state: 'not_created' }), teams })
    })
  )
  app.put(base + 'bots/:bot/avatar', async (c) => {
    const avatar = ConnectorBotAvatarRequestSchema.parse(await c.req.json())
    if (avatar.kind === 'upload') {
      const data = Buffer.from(avatar.png, 'base64')
      requireThat(
        data.length <= 2097152 && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
        400,
        'invalid_image'
      )
    }
    return locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        bot = text.parse(c.req.param('bot'))
      await knownBot(tx, p, bot)
      await tx.query(
        'INSERT INTO cn_avatars(host,bot,avatar) VALUES(?,?,?) ON CONFLICT(host,bot) DO UPDATE SET avatar=excluded.avatar',
        [p.host, bot, JSON.stringify(avatar)]
      )
      return c.body(null, 204)
    })
  })
  memberRoutes(app, s)
  accessRoutes(app, s)
}
function memberRoutes(app: App, s: Service) {
  app.get(base + 'github/users', async (c) => {
    const p = await connector(s.db, c),
      q = c.req.query('q') ?? ''
    requireThat(
      s.providers.github?.orgId === p.oid && (await own(s.db, p, 'github')).length,
      403,
      'not_linked'
    )
    if (!GITHUB_LOGIN_PATTERN.test(q)) return c.json({ members: [], complete: true })
    const user = await request(s, gh + '/users/' + q).catch((err) => {
      if (err.status !== 404) throw err
    })
    return c.json({
      members: user?.type === 'User' ? [{ id: String(user.id), name: user.login }] : [],
      complete: true
    })
  })
  app.get(base + 'linear/workspaces/:workspace/members', async (c) => {
    const p = await connector(s.db, c),
      cfg = s.providers.linear
    requireThat(
      cfg &&
        cfg.orgId === p.oid &&
        (await own(s.db, p, 'linear')).some((r) => r.workspace === c.req.param('workspace')),
      403,
      'not_linked'
    )
    const q = (c.req.query('q') ?? '').slice(0, 100)
    const data = await linear(
      s,
      await linearToken(s),
      `query Members($q:String!){ users(first:100,filter:{name:{containsIgnoreCase:$q}}){nodes{id name handle:displayName avatarUrl active guest app} pageInfo{hasNextPage}}}`,
      { q }
    )
    return c.json({
      members: data.users.nodes
        .filter(
          (v: Record<string, unknown>) => v.active === true && v.guest === false && v.app === false
        )
        .map((v: Record<string, string>) => ({
          id: v.id,
          name: v.name,
          handle: v.handle,
          avatarUrl: v.avatarUrl ?? undefined
        })),
      complete: !data.users.pageInfo.hasNextPage
    })
  })
  app.get(base + 'bots/:bot/slack/members', async (c) => {
    const p = await connector(s.db, c),
      q = (c.req.query('q') ?? '').toLowerCase(),
      team = c.req.query('team')
    const row = (await own(s.db, p, 'slack')).find(
      (r) =>
        r.bot === c.req.param('bot') &&
        slackTeams(s).includes(String(r.workspace)) &&
        (!team || r.workspace === team)
    )
    requireThat(row && s.providers.slack?.orgId === p.oid, 404, 'not_installed')
    const data = await request(s, 'https://slack.com/api/users.list?limit=200', {
      headers: auth(readBinding(s, row).oauth!)
    })
    requireThat(data.ok, 503, 'slack_unavailable')
    const members = []
    for (const user of data.members) {
      const name = user.real_name || user.name
      if (!user.deleted && name.toLowerCase().includes(q))
        members.push({
          id: user.id,
          name,
          avatarUrl: user.profile?.image_48,
          app: user.is_bot ? true : undefined
        })
    }
    return c.json({ members, complete: !data.response_metadata?.next_cursor })
  })
  app.get(base + 'discord/guilds/:workspace/people', async (c) => {
    const p = await connector(s.db, c),
      cfg = s.providers.discord,
      workspace = text.parse(c.req.param('workspace')),
      q = c.req.query('q') ?? ''
    requireThat(
      cfg &&
        cfg.orgId === p.oid &&
        cfg.guilds.includes(workspace) &&
        (await own(s.db, p, 'discord')).some(
          (r) => r.workspace === workspace && r.joined && r.bot_user === cfg.clientId
        ),
      403,
      'not_connected'
    )
    const headers = { authorization: 'Bot ' + cfg.botToken },
      path = `${discord}/guilds/${workspace}`
    const roles = await request(s, path + '/roles', { headers })
    const list = await request(
      s,
      path +
        '/members' +
        (q ? '/search?query=' + encodeURIComponent(q) + '&limit=100' : '?limit=100'),
      { headers }
    )
    return c.json({
      roles: roles
        .filter((r: { id: string }) => r.id !== workspace)
        .map((r: { id: string; name: string; color: number; position: number }) => ({
          id: '&' + r.id,
          name: r.name,
          color: r.color,
          position: r.position
        })),
      people: list.map(
        ({ user: u }: { user: { id: string; username: string; global_name: string } }) => ({
          id: u.id,
          name: u.global_name ?? u.username,
          handle: u.username,
          lastSeenAt: Date.now()
        })
      ),
      complete: list.length < 100
    })
  })
}
function accessRoutes(app: App, s: Service) {
  const path = base + 'access-requests'
  app.get(path, async (c) => {
    const p = await connector(s.db, c),
      rows = await s.db.query(
        'SELECT * FROM cn_access WHERE host=? AND expires>? ORDER BY created DESC',
        [p.host, Date.now()]
      )
    const data = (state: unknown) =>
      rows.filter((r) => r.decision === state).map((r) => JSON.parse(String(r.request)))
    return c.json({ requests: data(null), granted: data('granted') })
  })
  app.post(path + '/redeem', async (c) =>
    locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        body = ConnectorAccessRequestRedeemSchema.parse(await c.req.json())
      const row = await one(
        tx,
        'SELECT * FROM cn_access WHERE host=? AND digest=? AND expires>? AND decision IS NULL',
        p.host,
        digest(body.token),
        Date.now()
      )
      requireThat(row && (!body.botIds || body.botIds.includes(String(row.bot))), 404, 'not_found')
      await tx.query('UPDATE cn_access SET digest=NULL WHERE rid=?', [row.rid])
      return c.json(JSON.parse(String(row.request)))
    })
  )
  app.post(path + '/:rid/decision', async (c) =>
    locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        body = ConnectorAccessRequestDecisionSchema.parse(await c.req.json()),
        rid = c.req.param('rid')
      await tx.query(
        'UPDATE cn_access SET decision=?,digest=NULL WHERE host=? AND rid=? AND decision IS NULL',
        [body.decision, p.host, rid]
      )
      await audit(tx, p.uid, 'access_' + body.decision, rid)
      return c.body(null, 204)
    })
  )
}
