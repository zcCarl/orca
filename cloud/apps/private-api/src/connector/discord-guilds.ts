import {
  ConnectorDiscordJoinGuildRequestSchema,
  DISCORD_WORKSPACE,
  DISCORD_SNOWFLAKE_PATTERN
} from '@orca-cloud/connector-contract'
import {
  audit,
  Rejection,
  locked,
  requireThat,
  text,
  type App,
  type DB,
  type Service,
  type SqlRow
} from '../core.js'
import { connector, type Principal } from './identity.js'
import { clearInstall, installed } from './platform-store.js'
import { discord, ProviderFailure, request } from './platforms.js'
import { opKey } from './queue.js'

const guildPath = '/v1/connector/discord/guilds'
const accounts = (db: DB, p: Principal) =>
  db.query(
    `${installed} AND i.source='discord' AND l.uid=? AND l.oid=? ORDER BY l.created,l.lid,i.workspace`,
    [p.uid, p.oid]
  )

export function discordGuildViews(s: Service, items: SqlRow[]) {
  const byGuild = new Map<string, SqlRow[]>()
  const cfg = s.providers.discord
  if (!cfg) return []
  for (const row of items) {
    const workspace = String(row.workspace)
    if (row.oid !== cfg.orgId || !cfg.guilds.includes(workspace) || row.bot_user !== cfg.clientId)
      continue
    const group = byGuild.get(workspace) ?? []
    group.push(row)
    byGuild.set(workspace, group)
  }
  return Array.from(byGuild, ([guildId, rows]) => {
    const linked = rows
      .filter((row) => row.joined != null)
      .sort(
        (a, b) =>
          Number(a.joined) - Number(b.joined) || String(a.person).localeCompare(String(b.person))
      )
    const first = linked[0]
    const defaults = Object.fromEntries(
      rows.map((row) => [String(row.person), row.joined ? row.bot : null])
    )
    return {
      guildId,
      name: String((first ?? rows[0]!).name),
      installed: true,
      joined: !!first,
      connectedAt: first ? Number(first.joined) : null,
      defaultBotId: first?.bot ?? null,
      defaultBotByUserId: defaults
    }
  })
}

export function discordGuildRoutes(app: App, s: Service) {
  app.get(guildPath, async (c) => {
    const p = await connector(s.db, c)
    requireThat(s.providers.discord?.orgId === p.oid, 403, 'discord_not_allowed')
    const guilds = discordGuildViews(s, await accounts(s.db, p))
    return c.json({
      guilds: guilds.map(({ guildId, name, joined }) => ({ guildId, name, joined }))
    })
  })
  app.post(guildPath + '/:workspace/join', async (c) => {
    const p = await connector(s.db, c)
    ConnectorDiscordJoinGuildRequestSchema.parse(await c.req.json())
    const workspace = text.parse(c.req.param('workspace'))
    const cfg = s.providers.discord
    requireThat(
      cfg && cfg.orgId === p.oid && cfg.guilds.includes(workspace),
      403,
      'discord_not_allowed'
    )
    const snapshot = await accounts(s.db, p)
    const linked = snapshot.filter(
      (row) => row.workspace === DISCORD_WORKSPACE && row.bot_user === cfg.clientId
    )
    requireThat(linked.length, 403, 'not_linked')
    const headers = { authorization: 'Bot ' + cfg.botToken }
    const path = `${discord}/guilds/${workspace}`
    const members = new Set<string>()
    for (const row of linked) {
      requireThat(DISCORD_SNOWFLAKE_PATTERN.test(String(row.person)), 403, 'not_linked')
      try {
        const member = await request(s, `${path}/members/${row.person}`, { headers })
        requireThat(member.user?.id === row.person, 403, 'not_a_member')
        members.add(String(row.lid))
      } catch (error) {
        if (error instanceof ProviderFailure && error.status === 404) continue
        if (error instanceof Rejection) throw error
        throw new Rejection(503, 'discord_unavailable')
      }
    }
    const data = await request(s, path, { headers }).catch(() => {
      throw new Rejection(503, 'discord_unavailable')
    })
    requireThat(data.id === workspace, 403, 'wrong_workspace')
    const name = text.parse(data.name)
    const result = await locked(s.db, async (tx) => {
      const active = await connector(tx, c)
      requireThat(
        active.uid === p.uid &&
          active.oid === p.oid &&
          s.providers.discord === cfg &&
          cfg.guilds.includes(workspace),
        403,
        'not_linked'
      )
      const current = await accounts(tx, active)
      for (const account of linked) {
        requireThat(
          current.some(
            (row) =>
              row.workspace === DISCORD_WORKSPACE &&
              row.lid === account.lid &&
              row.person === account.person &&
              row.bot_user === cfg.clientId
          ),
          403,
          'not_linked'
        )
      }
      const now = Date.now()
      for (const account of linked) {
        const match = (row: SqlRow) => row.lid === account.lid && row.workspace === workspace
        const before = snapshot.find(match)
        const existing = current.find(match)
        requireThat(
          before?.iid === existing?.iid && before?.joined === existing?.joined,
          409,
          'guild_changed'
        )
        if (!members.has(String(account.lid))) {
          if (existing) await clearInstall(tx, existing.iid)
          continue
        }
        if (existing && existing.bot_user !== cfg.clientId) await clearInstall(tx, existing.iid)
        await tx.query(
          `INSERT INTO cn_installs(iid,lid,source,workspace,name,bot_user,metadata,joined) VALUES(?,?,'discord',?,?,?,'{}',?)
           ON CONFLICT(lid,workspace) DO UPDATE SET name=excluded.name,joined=COALESCE(cn_installs.joined,excluded.joined)`,
          [opKey(account.lid, workspace), account.lid, workspace, name, cfg.clientId, now]
        )
      }
      // A rejection thrown inside the transaction would restore the removed routes.
      if (!members.size) {
        await audit(tx, p.uid, 'discord_membership_ended', workspace)
        return null
      }
      const guild = discordGuildViews(s, await accounts(tx, active)).find(
        (item) => item.guildId === workspace
      )
      requireThat(guild?.joined, 403, 'not_connected')
      await audit(tx, p.uid, 'join_discord', workspace)
      return guild
    })
    requireThat(result, 403, 'not_a_member')
    return c.json({ guild: result })
  })
  app.delete(guildPath + '/:workspace', async (c) =>
    locked(s.db, async (tx) => {
      const p = await connector(tx, c)
      const workspace = text.parse(c.req.param('workspace'))
      requireThat(DISCORD_SNOWFLAKE_PATTERN.test(workspace), 400, 'invalid_workspace')
      for (const row of await accounts(tx, p)) {
        if (row.workspace !== workspace || !row.joined) continue
        await clearInstall(tx, row.iid, false)
        await tx.query('UPDATE cn_installs SET joined=NULL,bot=NULL,host=NULL WHERE iid=?', [
          row.iid
        ])
      }
      await audit(tx, p.uid, 'disconnect_discord', workspace)
      return c.json({ leftGuild: false })
    })
  )
}
