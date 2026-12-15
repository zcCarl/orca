import { createHmac, generateKeyPairSync, sign, randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { verifyPlatformDelivery } from './verify-platform-delivery.mts'
import { verifySlackPosts } from './verify-slack-posts.mts'
import { verifyLinearPosts } from './verify-linear-posts.mts'
import { verifyDiscordGuilds } from './verify-discord-guilds.mts'
import { id } from '../../apps/private-api/dist/core.js'
import {
  ConnectorDiscordStateSchema,
  ConnectorLinearStateSchema,
  ConnectorGitHubStateSchema,
  ConnectorBotSlackStateResponseSchema,
  ConnectorConnectRedeemSchema
} from '../../packages/connector-contract/dist/index.js'

export async function verifyPlatforms({
  api,
  service,
  base,
  orgId,
  token,
  wakeToken,
  call,
  hello,
  botId,
  say,
  poll,
  take,
  revision
}) {
  const app = { orgId, clientId: id(), clientSecret: id() },
    team = 'T000100',
    secondTeam = 'T000200',
    org = 'linear-org',
    guild = '123456789012345678',
    user = '223456789012345678',
    channel = '323456789012345678'
  const discord = generateKeyPairSync('ed25519'),
    github = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const keys = { slack: id(), github: id(), linear: id() }
  const old = service.providers,
    transport = service.connectRequest
  const prefix = '/v1/connector/',
    root = prefix + 'bots/' + botId
  const providers = {
    slack: { ...app, appId: 'A1', teamId: team, signingSecret: keys.slack },
    github: {
      ...app,
      appId: '12',
      appKey: github.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      signingSecret: keys.github,
      slug: 'private-app',
      installations: ['123']
    },
    linear: {
      ...app,
      signingSecret: keys.linear,
      actorId: 'service',
      mention: '@private-app',
      workspaceId: org
    },
    discord: {
      ...app,
      clientId: '423456789012345678',
      publicKey: Buffer.from(discord.publicKey.export({ format: 'jwk' }).x, 'base64url').toString(
        'hex'
      ),
      botToken: id(),
      guilds: [guild]
    }
  }
  const posted = []
  const secondSlackToken = id()
  const replies = {
    'slack.com/api/openid.connect.token': { access_token: id() },
    'slack.com/api/openid.connect.userInfo': {
      ok: true,
      sub: 'U1',
      name: 'Synthetic',
      'https://slack.com/team_id': team
    },
    'slack.com/api/oauth.v2.access': {
      ok: true,
      access_token: id(),
      team: { id: team, name: 'Local' },
      app_id: 'A1',
      authed_user: { id: 'U1' },
      bot_user_id: 'U2'
    },
    'github.com/login/oauth/access_token': { access_token: id() },
    'api.github.com/user': { id: 111, type: 'User', login: 'alice' },
    'api.github.com/user/installations': {
      installations: [{ id: 123, account: { login: 'local' } }]
    },
    'api.github.com/user/installations/123/repositories': {
      repositories: [{ id: 222, full_name: 'local/example' }]
    },
    'api.github.com/app/installations/123/access_tokens': { token: id() },
    'api.linear.app/oauth/token': { access_token: id() },
    'discord.com/api/v10/oauth2/token': { access_token: id() },
    'discord.com/api/v10/users/@me': { id: user, username: 'alice' },
    'discord.com/api/v10/users/@me/guilds': [{ id: guild, name: 'Local' }],
    ['discord.com/api/v10/guilds/' + guild]: { id: guild, name: 'Local' },
    ['discord.com/api/v10/guilds/' + guild + '/members/' + user]: { user: { id: user } }
  }
  const destinations = {
    'slack.com/api/chat.postMessage': { ok: true, ts: '173.1' },
    'api.github.com/repos/local/example/issues/7/comments': { node_id: 'comment' },
    'api.linear.app/graphql': {
      data: { commentCreate: { success: true, comment: { id: 'comment' } } }
    },
    ['discord.com/api/v10/channels/' + channel + '/messages']: { id: 'message' }
  }
  let fail = false
  let appWorkspace = org
  let appRefreshes = 0
  let onAppLookup
  const applicationToken = id(),
    rotated = id(),
    renewal = id()
  service.providers = providers
  service.connectRequest = async (url, init) => {
    assert.equal(init.redirect, 'error')
    const path = url.host + url.pathname
    if (path === 'slack.com/api/users.list') {
      const second = init.headers.get('authorization') === 'Bearer ' + secondSlackToken
      if (!second)
        assert(
          init.headers.get('authorization') ===
            'Bearer ' + replies['slack.com/api/oauth.v2.access'].access_token
        )
      return Response.json({
        ok: true,
        members: [{ id: second ? 'U4' : 'U1', real_name: second ? 'Beta' : 'Alpha' }]
      })
    }
    if (path === 'api.linear.app/oauth/token') {
      const form = init.body
      if (form.get('grant_type') === 'refresh_token') {
        assert(form.get('refresh_token') === renewal)
        appRefreshes++
        return Response.json({ access_token: rotated, refresh_token: id(), expires_in: 3600 })
      }
      if (form.get('redirect_uri') === service.origins.connector + '/oauth/linear/app/callback') {
        return Response.json({
          access_token: applicationToken,
          refresh_token: renewal,
          expires_in: 3600
        })
      }
    }
    if (
      path === 'api.linear.app/graphql' &&
      init.headers.get('authorization') === 'Bearer ' + applicationToken
    ) {
      await onAppLookup?.()
      return Response.json({
        data: { viewer: { app: true, id: 'service', organization: { id: appWorkspace } } }
      })
    }
    if (
      path === 'api.linear.app/graphql' &&
      JSON.parse(init.body).query.includes('query Members')
    ) {
      assert(init.headers.get('authorization') === 'Bearer ' + rotated)
      const member = { id: 'L1', name: 'Alice', active: true, guest: false, app: false }
      return Response.json({
        data: {
          users: {
            nodes: [
              member,
              { ...member, id: 'L2', guest: true },
              { ...member, id: 'L3', app: true },
              { ...member, id: 'L4', active: false }
            ],
            pageInfo: { hasNextPage: false }
          }
        }
      })
    }
    if (path === 'api.linear.app/graphql' && JSON.parse(init.body).query.includes('viewer'))
      return Response.json({
        data: {
          viewer: {
            id: 'L1',
            active: true,
            guest: false,
            app: false,
            name: 'Alice',
            displayName: 'alice',
            organization: { id: org, name: 'Local', urlKey: 'local' }
          }
        }
      })
    if (destinations[path]) {
      if (path === 'api.linear.app/graphql')
        assert(init.headers.get('authorization') === 'Bearer ' + rotated)
      assert(init.headers.get('authorization'))
      posted.push(path)
      if (fail) throw new Error('synthetic_uncertain')
      return Response.json(destinations[path])
    }
    assert(replies[path], 'unregistered provider route')
    return Response.json(replies[path])
  }
  async function connect(source, install = false, access) {
    const loopbackNonce = randomBytes(32).toString('base64url'),
      route = prefix + source + '/connect'
    const start = install
      ? await call(root + '/slack/apps', 'POST', { v: 1, teamId: access?.team ?? team })
      : await call(route, 'POST', {
          v: 1,
          loopbackPort: 12345,
          loopbackNonce,
          addAccess: access?.request
        })
    const url = new URL(start.authorizeUrl)
    assert.equal(url.origin, service.origins.connector)
    const step = await fetch(base + url.pathname + url.search, { redirect: 'manual' })
    assert.equal(step.status, 303)
    const redirect = new URL(step.headers.get('location'))
    if (install) assert.equal(redirect.searchParams.get('team'), access?.team ?? team)
    if (source === 'slack' && !install && providers.slack.teamIds)
      assert(!redirect.searchParams.has('team'))
    const cookie = step.headers.get('set-cookie').split(';')[0]
    const callback = new URL(redirect.searchParams.get('redirect_uri'))
    assert.equal(callback.origin, service.origins.connector)
    let result = await fetch(
      base + callback.pathname + '?code=' + id() + '&state=' + redirect.searchParams.get('state'),
      { redirect: 'manual', headers: { cookie } }
    )
    if (install) {
      assert.equal(result.status, access?.reject ? 403 : 200)
      return
    }
    assert.equal(result.status, 303)
    if (access?.install) {
      const page = new URL(result.headers.get('location'))
      assert.equal(
        page.origin + page.pathname,
        'https://github.com/apps/private-app/installations/new'
      )
      const nextState = page.searchParams.get('state')
      assert(nextState && nextState !== redirect.searchParams.get('state'))
      const nextCookie = result.headers.get('set-cookie').split(';')[0]
      assert(nextCookie !== cookie)
      const finish = (browser) =>
        fetch(
          base +
            callback.pathname +
            '?code=' +
            id() +
            '&state=' +
            nextState +
            '&installation_id=' +
            (access.installationId ?? '123'),
          { redirect: 'manual', headers: { cookie: browser } }
        )
      assert.equal((await finish(cookie)).status, 410)
      access.install()
      result = await finish(nextCookie)
      assert.equal(result.status, access.reject ? 403 : 303)
      assert.equal((await finish(nextCookie)).status, 410)
      if (access.reject) return
    }
    const local = new URL(result.headers.get('location'))
    assert.equal(local.origin, 'http://127.0.0.1:12345')
    assert.equal(local.searchParams.get('n'), loopbackNonce)
    const body = { v: 1, result: local.searchParams.get('r') }
    const linked = ConnectorConnectRedeemSchema.parse(await call(route + '/redeem', 'POST', body))
    if (source === 'linear') assert.equal(linked.install, 'needs_admin')
    await call(route + '/redeem', 'POST', body, token, 410)
  }
  const auth = (source, payload) => {
    const raw = JSON.stringify(payload),
      time = String(Math.floor(Date.now() / 1000)),
      mac = (prefix = '') =>
        createHmac('sha256', keys[source])
          .update(prefix + raw)
          .digest('hex')
    if (source === 'slack')
      return { 'x-slack-request-timestamp': time, 'x-slack-signature': 'v0=' + mac(`v0:${time}:`) }
    if (source === 'github')
      return {
        'x-github-event': 'issue_comment',
        'x-github-delivery': id(),
        'x-hub-signature-256': 'sha256=' + mac()
      }
    if (source === 'linear') return { 'linear-delivery': id(), 'linear-signature': mac() }
    return {
      'x-signature-timestamp': time,
      'x-signature-ed25519': sign(null, Buffer.from(time + raw), discord.privateKey).toString('hex')
    }
  }
  try {
    const spaces = { slack: team, github: '123', linear: org, discord: guild }
    hello.sources = Object.keys(spaces)
    hello.triggers = []
    hello.bots[0].sharedAppWorkspaces = Object.entries(spaces).map(([source, workspaceId]) => ({
      source,
      workspaceId,
      members: []
    }))
    await say()
    for (const source of hello.sources) {
      await connect(source)
      if (source === 'github') {
        const installations = replies['api.github.com/user/installations']
        const visible = installations.installations
        const user = replies['api.github.com/user']
        await connect(source, false, { request: { workspace: 'LoCaL' } })
        await connect(source, false, { request: {}, install: () => {} })
        installations.installations = []
        await connect(source, false, {
          request: { workspace: 'local' },
          install: () => {
            installations.installations = visible
          }
        })
        await connect(source, false, {
          request: { workspace: 'other' },
          install: () => {},
          reject: true
        })
        await connect(source, false, {
          request: {},
          installationId: '999',
          install: () => {},
          reject: true
        })
        await connect(source, false, {
          request: {},
          install: () => {
            user.id = 222
          },
          reject: true
        })
        user.id = 111
        await call(prefix + 'linear/connect', 'POST', { v: 1, addAccess: {} }, token, 400)
        console.log(
          'OK: GitHub addAccess / reachable login / install and recheck / wrong account, workspace, installation and stale callback refused'
        )
      }
      if (source === 'linear') {
        const state = async () =>
          ConnectorLinearStateSchema.parse(await call(prefix + 'linear/state'))
        const before = await state()
        assert.equal(before.workspaces[0].installed, false)
        assert.equal(before.installUrl, service.origins.connector + '/oauth/linear/app/install')
        async function installLinear(expected) {
          const start = await fetch(base + new URL(before.installUrl).pathname, {
            redirect: 'manual'
          })
          assert.equal(start.status, 303)
          const authorization = new URL(start.headers.get('location'))
          assert.equal(authorization.origin, 'https://linear.app')
          assert.equal(authorization.searchParams.get('actor'), 'app')
          const callback = new URL(authorization.searchParams.get('redirect_uri'))
          assert.equal(callback.origin, service.origins.connector)
          const cookie = start.headers.get('set-cookie').split(';')[0]
          const finish = () =>
            fetch(
              base +
                callback.pathname +
                '?code=' +
                id() +
                '&state=' +
                authorization.searchParams.get('state'),
              { redirect: 'manual', headers: { cookie } }
            )
          assert.equal((await finish()).status, expected)
          assert.equal((await finish()).status, 410)
        }
        appWorkspace = 'other-org'
        await installLinear(403)
        assert.equal((await state()).workspaces[0].installed, false)
        appWorkspace = org
        await installLinear(200)
        assert.equal((await state()).workspaces[0].installed, true)
        const rows = await service.db.query('SELECT grant_data FROM cn_linear_apps', [])
        assert.equal(rows.length, 1)
        assert(
          !rows[0].grant_data.includes(applicationToken) && !rows[0].grant_data.includes(renewal)
        )
        await service.db.query('UPDATE cn_linear_apps SET expires=?', [Date.now() + 1000])
        const members = await call(prefix + 'linear/workspaces/' + org + '/members?q=Alice')
        assert.deepEqual(
          members.members.map((v) => v.id),
          ['L1']
        )
        assert.equal(appRefreshes, 1)
        onAppLookup = async () => {
          const event = {
            type: 'OAuthApp',
            action: 'revoked',
            organizationId: org,
            webhookTimestamp: Date.now()
          }
          const result = await fetch(base + '/events/linear', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...auth('linear', event) },
            body: JSON.stringify(event)
          })
          assert.equal(result.status, 200)
        }
        await installLinear(410)
        onAppLookup = undefined
        assert.equal((await state()).workspaces[0].installed, false)
        const revoked = await service.db.query('SELECT grant_data,expires FROM cn_linear_apps', [])
        assert.equal(revoked[0].grant_data, '')
        assert.equal(Number(revoked[0].expires), 0)
        await installLinear(200)
        await service.db.query('UPDATE cn_linear_apps SET expires=?', [Date.now() + 1000])
        await call(prefix + 'linear/workspaces/' + org + '/members?q=Alice')
        assert.equal(appRefreshes, 2)
        console.log(
          'OK: signed Linear revocation during app lookup / stale callback rejected / grant removed / explicit reinstall'
        )
        console.log(
          'OK: Linear personal link / admin install / wrong workspace and replay refused / encrypted grant / refresh / active member filter'
        )
      }
      if (source === 'slack') {
        await connect('slack', true)
        assert.equal(
          ConnectorBotSlackStateResponseSchema.parse(await call(root + '/slack')).state,
          'installed'
        )
        const original = providers.slack
        const { teamId, ...common } = original
        providers.slack = { ...common, teamIds: [teamId, secondTeam] }
        const info = replies['slack.com/api/openid.connect.userInfo']
        const primaryGrant = replies['slack.com/api/oauth.v2.access']
        const state = async () =>
          ConnectorBotSlackStateResponseSchema.parse(await call(root + '/slack'))
        const members = async (which) =>
          (await call(root + '/slack/members?team=' + which)).members.map((m) => m.id)
        const uninstall = async (which, status) => {
          const payload = {
            type: 'event_callback',
            team_id: which,
            api_app_id: 'A1',
            event_id: id(),
            event: { type: 'app_uninstalled' }
          }
          await call('/events/slack', 'POST', payload, null, status, auth('slack', payload))
        }
        await call(root + '/slack/apps', 'POST', { v: 1, teamId: 'T009999' }, token, 409)
        await uninstall('T009999', 403)
        replies['slack.com/api/openid.connect.userInfo'] = {
          ...info,
          sub: 'U4',
          'https://slack.com/team_id': secondTeam
        }
        await connect('slack')
        await connect('slack', true, { team: secondTeam, reject: true })
        assert.deepEqual(
          (await state()).teams.map((t) => t.teamId),
          [team]
        )
        replies['slack.com/api/oauth.v2.access'] = {
          ...primaryGrant,
          team: { id: secondTeam, name: 'Beta' },
          authed_user: { id: 'U4' },
          bot_user_id: 'U5',
          access_token: secondSlackToken
        }
        await connect('slack', true, { team: secondTeam })
        replies['slack.com/api/oauth.v2.access'] = primaryGrant
        replies['slack.com/api/openid.connect.userInfo'] = info
        const both = await state()
        assert.equal(both.teamId, team)
        assert.deepEqual(
          both.teams.map((t) => t.teamId),
          [team, secondTeam]
        )
        assert.deepEqual(await members(team), ['U1'])
        assert.deepEqual(await members(secondTeam), ['U4'])
        await verifySlackPosts({
          service,
          call,
          root,
          token,
          hello,
          say,
          team,
          secondTeam,
          primary: primaryGrant.access_token,
          secondary: secondSlackToken,
          reinstallPrimary: () => connect('slack', true, { team }),
          uninstall
        })
        assert.deepEqual(
          (await state()).teams.map((t) => t.teamId),
          [team]
        )
        await call(root + '/slack/members?team=' + secondTeam, 'GET', undefined, token, 404)
        await call(prefix + 'links/slack/' + secondTeam + '/U4', 'DELETE', undefined, token, 204)
        providers.slack = original
        console.log(
          'OK: Slack two workspaces / pinned install / wrong team denied / member isolation / scoped removal'
        )
      } else {
        if (source === 'discord')
          await verifyDiscordGuilds({
            service,
            call,
            connect,
            token,
            botId,
            user,
            guild,
            replies,
            auth,
            hello,
            say
          })
        const scope =
          source === 'discord'
            ? '/guilds/' + guild
            : source === 'linear'
              ? '/workspaces/' + org
              : ''
        await call(prefix + source + scope + '/default-bot', 'PUT', { v: 1, botId }, token, 204)
        const schema = {
          discord: ConnectorDiscordStateSchema,
          github: ConnectorGitHubStateSchema,
          linear: ConnectorLinearStateSchema
        }[source]
        schema.parse(await call(prefix + source + '/state'))
        if (source === 'linear') await verifyLinearPosts({ service, call, root, token, rotated })
      }
      await verifyPlatformDelivery({
        source,
        team,
        org,
        providers,
        user,
        channel,
        guild,
        auth,
        call,
        say,
        take,
        botId,
        poll,
        posted,
        prefix,
        revision,
        token,
        service,
        api,
        base,
        wakeToken,
        setFailure: (next) => {
          fail = next
        }
      })
    }
  } finally {
    service.providers = old
    service.connectRequest = transport
  }
}
