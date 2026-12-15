import { existsSync, readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { SignJWT } from 'jose'
import { createPrivateKey } from 'node:crypto'
import {
  CONNECTOR_CONNECT_SOURCES,
  sealConnectLogin,
  type ConnectorConnectSource,
  type ConnectorConnectStartRequest,
  type ConnectorConnectRedeem
} from '@orca-cloud/connector-contract'
import { requireThat, Rejection, text, type Service } from '../core.js'

export const sourceSchema = z.enum(CONNECTOR_CONNECT_SOURCES)
const shared = { orgId: text, clientId: text, clientSecret: text }
const config = z.strictObject({
  slack: z
    .strictObject({
      ...shared,
      appId: text,
      signingSecret: text,
      teamId: text.optional(),
      teamIds: z.array(text).min(1).max(200).optional()
    })
    .refine(
      (cfg) =>
        Boolean(cfg.teamId) !== Boolean(cfg.teamIds) &&
        (!cfg.teamIds || new Set(cfg.teamIds).size === cfg.teamIds.length)
    )
    .optional(),
  github: z
    .strictObject({
      ...shared,
      appId: text,
      slug: z.string().regex(/^[\w-]+$/),
      signingSecret: text,
      appKey: z.string().min(100),
      installations: z.array(z.string().regex(/^\d+$/)).min(1)
    })
    .optional(),
  linear: z
    .strictObject({
      ...shared,
      signingSecret: text,
      workspaceId: text,
      actorToken: z.string().min(16).optional(),
      actorId: text.optional(),
      mention: text
    })
    .refine((cfg) => !cfg.actorToken || !!cfg.actorId)
    .optional(),
  discord: z
    .strictObject({
      ...shared,
      botToken: text,
      publicKey: z.string().regex(/^[0-9a-fA-F]{64}$/),
      guilds: z.array(z.string().regex(/^\d{17,20}$/)).min(1)
    })
    .optional()
})
export type Providers = z.infer<typeof config>
export function slackTeams(s: Service): readonly string[] {
  const cfg = s.providers.slack
  return cfg?.teamIds ?? (cfg?.teamId ? [cfg.teamId] : [])
}
export const providers = (file: string) =>
  config.parse(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {})
export type Source = ConnectorConnectSource
export type Binding = {
  source: Source
  workspace: string
  name: string
  botUser: string
  repos?: { fullName: string; id: string }[]
  accountLogin?: string
  oauth?: string
  guild?: boolean
}
export type TripResult = {
  identity: ConnectorConnectRedeem['identity']
  workspace?: ConnectorConnectRedeem['workspace']
  bindings: Binding[]
  sealedLogin?: string
  source: Source
  workspaceId: string
  appGrant?: string
  install: ConnectorConnectRedeem['install']
}
export const nonce = () => randomBytes(32).toString('base64url')
export const callback = (s: Service, source: Source) =>
  `${s.origins.connector}/oauth/${source}/callback`
export type Mode = 'connect' | 'install'
export function authorization(
  s: Service,
  source: Source,
  state: string,
  req: ConnectorConnectStartRequest,
  mode: Mode
) {
  const cfg = s.providers[source]
  requireThat(cfg, 503, 'app_unconfigured')
  const bases = {
    slack:
      mode === 'install'
        ? 'https://slack.com/oauth/v2/authorize'
        : 'https://slack.com/openid/connect/authorize',
    github: 'https://github.com/login/oauth/authorize',
    linear: 'https://linear.app/oauth/authorize',
    discord: 'https://discord.com/oauth2/authorize'
  }
  const url = new URL(bases[source])
  const query = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: callback(s, source),
    state,
    response_type: 'code'
  })
  if (source === 'github') {
    if (req.switchAccount) query.set('prompt', 'select_account')
  } else if (source === 'slack') {
    const teams = slackTeams(s)
    if (mode === 'install') {
      const team = 'installTeam' in req ? req.installTeam : undefined
      requireThat(typeof team === 'string' && teams.includes(team), 409, 'wrong_workspace')
      query.set('team', team)
    } else if (teams.length === 1) query.set('team', teams[0]!)
    query.set(
      'scope',
      mode === 'install'
        ? 'app_mentions:read,chat:write,channels:history,groups:history,im:history,users:read,channels:read,groups:read'
        : 'openid profile email'
    )
  } else if (source === 'discord') {
    query.set(
      'scope',
      mode === 'install' ? 'identify guilds bot applications.commands' : 'identify guilds'
    )
    if (mode === 'install') query.set('permissions', '3072')
    if (req.switchAccount) query.set('prompt', 'consent')
  } else {
    query.set('scope', req.loginKey ? 'read,write' : 'read')
    if (req.switchAccount) query.set('prompt', 'consent')
  }
  url.search = query.toString()
  return url.href
}
export class ProviderFailure extends Error {
  constructor(
    readonly status: number,
    readonly deferredSeconds: number = 60
  ) {
    super('provider_failure')
  }
}
const targets = new Set([
  'https://slack.com',
  'https://github.com',
  'https://api.github.com',
  'https://api.linear.app',
  'https://discord.com'
])
export async function request(s: Service, url: string, options: RequestInit = {}) {
  const endpoint = new URL(url)
  requireThat(
    targets.has(endpoint.origin) && !endpoint.username && !endpoint.password,
    400,
    'invalid_provider_url'
  )
  const headers = new Headers(options.headers)
  headers.set('accept', 'application/json')
  headers.set('user-agent', 'orca-private-connector')
  const r = await s.connectRequest(endpoint, {
    ...options,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  })
  if (!r.ok)
    throw new ProviderFailure(
      r.status,
      Math.min(3600, Math.max(1, Number(r.headers.get('retry-after')) || 60))
    )
  if (r.status === 204) return {}
  const raw = await r.text()
  if (raw.length > 8 * 1024 * 1024) throw new ProviderFailure(413)
  return JSON.parse(raw)
}
export const auth = (token: string) => ({ authorization: 'Bearer ' + token })
export const json = (body: object, token: string, method = 'POST') => ({
  method,
  headers: { ...auth(token), 'content-type': 'application/json' },
  body: JSON.stringify(body)
})
export async function linear(s: Service, token: string, query: string, variables: object = {}) {
  const answer = await request(
    s,
    'https://api.linear.app/graphql',
    json({ query, variables }, token)
  )
  if (!answer.data || answer.errors?.length) throw new ProviderFailure(422)
  return answer.data
}
export const discord = 'https://discord.com/api/v10'
export const gh = 'https://api.github.com'
export async function githubInstallation(s: Service, workspace: string, repo: string) {
  const cfg = s.providers.github
  requireThat(cfg?.installations.includes(workspace) && /^\d+$/.test(repo), 403, 'not_installed')
  const now = Math.floor(Date.now() / 1000)
  const jwt = await new SignJWT({})
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(cfg!.appId)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + 480)
    .sign(createPrivateKey(cfg!.appKey))
  const data = await request(
    s,
    `${gh}/app/installations/${workspace}/access_tokens`,
    json({ repository_ids: [Number(repo)] }, jwt)
  )
  return z.string().min(1).parse(data.token)
}
async function gitWorkspaces(s: Service, token: string) {
  const bindings: Binding[] = [],
    cfg = s.providers.github!,
    headers = auth(token)
  for (let page = 1; page <= 10; page++) {
    const data = await request(s, `${gh}/user/installations?per_page=100&page=${page}`, { headers })
    for (const item of data.installations) {
      const workspace = String(item.id)
      if (!cfg.installations.includes(workspace) || item.suspended_at) continue
      const repos: { fullName: string; id: string }[] = []
      for (let n = 1; n <= 100; n++) {
        const result = await request(
          s,
          `${gh}/user/installations/${workspace}/repositories?per_page=100&page=${n}`,
          { headers }
        )
        for (const r of result.repositories) repos.push({ fullName: r.full_name, id: String(r.id) })
        if (result.repositories.length < 100) break
      }
      bindings.push({
        source: 'github',
        workspace,
        name: item.account.login,
        accountLogin: item.account.login,
        botUser: cfg.slug + '[bot]',
        repos
      })
    }
    if (data.installations.length < 100) break
  }
  return bindings
}
export async function discordGuilds(s: Service, token: string) {
  const guilds: Binding[] = []
  const cfg = s.providers.discord!
  const list = await request(s, discord + '/users/@me/guilds?limit=200', { headers: auth(token) })
  for (const guild of list) {
    if (!cfg.guilds.includes(guild.id)) continue
    const membership = await request(s, discord + '/guilds/' + guild.id, {
      headers: { authorization: 'Bot ' + cfg.botToken }
    }).catch(() => null)
    if (membership?.id === guild.id)
      guilds.push({
        source: 'discord',
        workspace: guild.id,
        name: guild.name,
        botUser: cfg.clientId,
        guild: true
      })
  }
  return guilds
}
export async function exchange(
  s: Service,
  source: Source,
  code: string,
  req: ConnectorConnectStartRequest,
  mode: Mode
): Promise<TripResult> {
  const cfg = s.providers[source]!
  const endpoints = {
    slack:
      mode === 'install'
        ? 'https://slack.com/api/oauth.v2.access'
        : 'https://slack.com/api/openid.connect.token',
    github: 'https://github.com/login/oauth/access_token',
    linear: 'https://api.linear.app/oauth/token',
    discord: discord + '/oauth2/token'
  }
  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: callback(s, source)
  })
  const grant = await request(s, endpoints[source], { method: 'POST', body })
  const token = z.string().min(1).max(8192).parse(grant.access_token),
    headers = auth(token)
  if (source === 'slack') {
    if (mode === 'install') {
      const team = text.parse(grant.team?.id)
      requireThat(
        grant.ok && slackTeams(s).includes(team) && grant.app_id === s.providers.slack!.appId,
        403,
        'wrong_workspace'
      )
      return {
        source,
        workspaceId: team,
        identity: { userId: text.parse(grant.authed_user.id), name: '', handle: '' },
        bindings: [
          {
            source,
            workspace: team,
            name: grant.team.name,
            botUser: text.parse(grant.bot_user_id),
            oauth: token
          }
        ],
        install: 'installed'
      }
    }
    const info = await request(s, 'https://slack.com/api/openid.connect.userInfo', { headers })
    const team = text.parse(info['https://slack.com/team_id'])
    requireThat(info.ok && slackTeams(s).includes(team), 403, 'wrong_workspace')
    return {
      source,
      workspaceId: team,
      identity: {
        userId: text.parse(info['https://slack.com/user_id'] ?? info.sub),
        name: info.name,
        handle: info.name
      },
      workspace: { id: team, name: info['https://slack.com/team_name'] ?? team, urlKey: team },
      bindings: [],
      install: 'none'
    }
  }
  if (source === 'discord') {
    const user = await request(s, discord + '/users/@me', { headers })
    const bindings = await discordGuilds(s, token)
    return {
      source,
      workspaceId: 'discord.com',
      identity: {
        userId: text.parse(user.id),
        name: user.global_name ?? user.username,
        handle: user.username
      },
      bindings,
      install: 'none'
    }
  }
  if (source === 'github') {
    const user = await request(s, gh + '/user', { headers }),
      bindings = await gitWorkspaces(s, token)
    requireThat(user.type === 'User' && Number.isSafeInteger(user.id), 403, 'wrong_account')
    return {
      source,
      workspaceId: 'github.com',
      identity: { userId: String(user.id), name: user.name ?? user.login, handle: user.login },
      bindings,
      install: bindings.length ? 'installed' : 'none'
    }
  }
  const { viewer } = await linear(
    s,
    token,
    'query { viewer { id name displayName email active guest app organization { id name urlKey } } }'
  )
  requireThat(
    viewer.active === true && viewer.guest === false && viewer.app === false,
    403,
    'not_a_member'
  )
  const workspace = viewer.organization
  requireThat(workspace.id === s.providers.linear!.workspaceId, 403, 'wrong_workspace')
  const sealedLogin = req.loginKey
    ? sealConnectLogin(req.loginKey, {
        accessToken: token,
        refreshToken: z.string().min(1).parse(grant.refresh_token),
        expiresAt: Date.now() + z.number().positive().parse(grant.expires_in) * 1000,
        clientId: cfg.clientId
      })
    : undefined
  return {
    source,
    workspaceId: workspace.id,
    workspace,
    identity: {
      userId: viewer.id,
      name: viewer.name,
      handle: viewer.displayName,
      email: viewer.email
    },
    bindings: [],
    sealedLogin,
    install: 'needs_admin'
  }
}
