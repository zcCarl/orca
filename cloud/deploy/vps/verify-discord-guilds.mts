import assert from 'node:assert/strict'
import {
  ConnectorDiscordGuildsResponseSchema,
  ConnectorDiscordJoinGuildResponseSchema,
  ConnectorDiscordStateSchema,
  ConnectorDiscordDisconnectResponseSchema
} from '../../packages/connector-contract/dist/index.js'

export async function verifyDiscordGuilds({
  service,
  call,
  connect,
  token,
  botId,
  user,
  guild,
  auth,
  hello,
  say,
  replies
}) {
  const second = '623456789012345678'
  const other = '723456789012345678'
  const base = '/v1/connector/discord'
  const route = base + '/guilds'
  const state = async () => ConnectorDiscordStateSchema.parse(await call(base + '/state'))
  const list = async () => ConnectorDiscordGuildsResponseSchema.parse(await call(route))
  const join = async (id) =>
    ConnectorDiscordJoinGuildResponseSchema.parse(
      await call(`${route}/${id}/join`, 'POST', { v: 1 })
    ).guild
  const setDefault = (id, person, bot) =>
    call(
      (id ? `${route}/${id}` : base) + '/default-bot',
      'PUT',
      { v: 1, userId: person, botId: bot },
      token,
      204
    )
  const api = 'discord.com/api/v10'
  const original = service.connectRequest
  const config = service.providers.discord
  const identity = replies[api + '/users/@me']
  const guilds = replies[api + '/users/@me/guilds']
  const allowed = config.guilds
  const membership = new Map()
  const workspace = hello.bots[0].sharedAppWorkspaces.find(
    (row) => row.source === 'discord' && row.workspaceId === guild
  )
  const originalMembers = workspace.members
  const guest = '823456789012345678'
  const send = async (person, sequence) => {
    const event = {
      application_id: config.clientId,
      type: 2,
      id: String(810000000000000000n + BigInt(sequence)),
      member: { user: { id: person, username: 'Synthetic' } },
      data: { name: 'ask', options: [{ name: 'message', value: 'routing check' }] },
      channel_id: '823456789012345679',
      guild_id: guild
    }
    await call('/events/discord', 'POST', event, null, 200, auth('discord', event))
  }
  const deliveries = async () =>
    (
      await service.db.query(
        `SELECT d.did,d.state,d.payload IS NULL AS cleared,l.person FROM cn_deliveries d
     LEFT JOIN cn_installs i ON d.topic='install:' || i.iid LEFT JOIN cn_links l ON l.lid=i.lid
     WHERE d.source='discord' ORDER BY d.seq`
      )
    ).map((row) => ({ ...row, cleared: Boolean(row.cleared) }))
  try {
    assert.deepEqual((await state()).guilds, [])
    assert.deepEqual((await list()).guilds, [{ guildId: guild, name: 'Local', joined: false }])
    config.guilds = [guild, other]
    replies[api + '/users/@me'] = { id: second, username: 'bob' }
    replies[api + '/users/@me/guilds'] = [...guilds, { id: other, name: 'Other' }]
    service.connectRequest = async (url, init) => {
      const path = url.host + url.pathname
      for (const [person, status] of membership) {
        if (path === `${api}/guilds/${guild}/members/${person}`)
          return Response.json({}, { status })
      }
      if (path === `${api}/guilds/${other}/members/${user}`)
        return Response.json({}, { status: 404 })
      if (path === `${api}/guilds/${other}`) return Response.json({ id: other, name: 'Other' })
      if ([guild, other].some((id) => path === `${api}/guilds/${id}/members/${second}`))
        return Response.json({ user: { id: second } })
      return original(url, init)
    }
    await connect('discord')
    assert.equal((await state()).accounts.length, 2)
    assert.deepEqual((await list()).guilds.map((g) => g.guildId).sort(), [guild, other])
    const first = await join(guild)
    assert.equal(first.joined, true)
    assert.deepEqual(first.defaultBotByUserId, { [user]: null, [second]: null })
    await setDefault(guild, user, botId)
    await setDefault(null, second, botId)
    const repeat = await join(guild)
    assert.equal(repeat.connectedAt, first.connectedAt)
    assert.deepEqual(repeat.defaultBotByUserId, { [user]: botId, [second]: null })
    assert.deepEqual((await join(other)).defaultBotByUserId, { [second]: null })
    await setDefault(other, second, botId)
    await call(`${route}/${other}/default-bot`, 'PUT', { v: 1, userId: user, botId }, token, 404)
    assert.equal((await state()).guilds.length, 2)
    const removed = ConnectorDiscordDisconnectResponseSchema.parse(
      await call(`${route}/${other}`, 'DELETE')
    )
    assert.equal(removed.leftGuild, false)
    const after = await state()
    assert.deepEqual(after.guilds, [repeat])
    assert.equal(after.accounts.find((row) => row.userId === second).defaultBotId, botId)
    assert.equal((await list()).guilds.find((row) => row.guildId === other).joined, false)
    await call(`${route}/${other}/people`, 'GET', undefined, token, 403)
    await setDefault(guild, second, botId)
    workspace.members = [second, guest]
    await say()
    assert.deepEqual(await deliveries(), [])
    await send(user, 1)
    await send(second, 2)
    const initial = await deliveries()
    assert.deepEqual(
      initial.map((row) => row.person),
      [user, second]
    )
    assert.ok(initial.every((row) => row.state === 'queued' && !row.cleared))
    await setDefault(guild, second, null)
    await send(second, 3)
    const cancelled = await deliveries()
    assert.deepEqual(cancelled, [initial[0], { ...initial[1], state: 'cancelled', cleared: true }])
    await send(guest, 4)
    const guestQueue = await deliveries()
    assert.equal(guestQueue.length, 3)
    assert.equal(guestQueue[2].person, user)
    assert.equal(guestQueue[2].state, 'queued')
    await setDefault(guild, second, botId)
    await send(second, 5)
    const pending = await deliveries()
    assert.equal(pending.length, 4)
    assert.equal(pending[3].person, second)
    assert.equal(pending[3].state, 'queued')
    const prior = await state()
    membership.set(user, 404)
    membership.set(second, 503)
    await call(`${route}/${guild}/join`, 'POST', { v: 1 }, token, 503)
    assert.deepEqual(await state(), prior)
    assert.deepEqual(await deliveries(), pending)
    membership.delete(second)
    assert.deepEqual((await join(guild)).defaultBotByUserId, { [second]: botId })
    const partial = await deliveries()
    assert.equal(partial.length, 4)
    assert.deepEqual(partial[3], pending[3])
    assert.ok(partial.slice(0, 3).every((row) => row.state === 'cancelled' && row.cleared))
    await call(`${route}/${guild}/default-bot`, 'PUT', { v: 1, userId: user, botId }, token, 404)
    membership.set(second, 404)
    await call(`${route}/${guild}/join`, 'POST', { v: 1 }, token, 403)
    assert.deepEqual((await state()).guilds, [])
    const ended = await deliveries()
    assert.equal(ended.length, 4)
    assert.ok(ended.every((row) => row.state === 'cancelled' && row.cleared))
    workspace.members = originalMembers
    await say()
    console.log(
      'OK: Discord signed delivery / cleared default isolated / invited member retained / scoped queue cancellation and payload removal'
    )
    assert.equal(
      (await list()).guilds.some((row) => row.guildId === guild),
      false
    )
    assert.deepEqual((await state()).accounts, prior.accounts)
    await call(`${route}/${guild}/people`, 'GET', undefined, token, 403)
    membership.clear()
    assert.deepEqual((await join(guild)).defaultBotByUserId, { [user]: null, [second]: null })
    await setDefault(guild, user, botId)
    await call(`/v1/connector/links/discord/discord.com/${second}`, 'DELETE', undefined, token, 204)
    const kept = await state()
    assert.deepEqual(
      kept.accounts.map((row) => row.userId),
      [user]
    )
    assert.deepEqual(
      kept.guilds.map((row) => row.defaultBotByUserId),
      [{ [user]: botId }]
    )
    console.log(
      'OK: Discord two users and guilds / per-user defaults / outage preserved / partial and full departure / clean rejoin / unlink isolation (simulated HTTP)'
    )
  } finally {
    workspace.members = originalMembers
    config.guilds = allowed
    replies[api + '/users/@me'] = identity
    replies[api + '/users/@me/guilds'] = guilds
    service.connectRequest = original
  }
}
