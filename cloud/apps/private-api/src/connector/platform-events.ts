import { createHmac, createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'
import type { ConnectorSourceEvent } from '@orca-cloud/connector-contract'
import { equal, minute, requireThat, type Service } from '../core.js'
import { authentic } from './webhook-signatures.js'
import { slackTeams, type Source } from './platforms.js'

export type ReplyTarget =
  | { source: 'slack'; channel: string; thread?: string }
  | { source: 'github'; repo: string; repoId: string; number: number }
  | { source: 'linear'; issue: string }
  | { source: 'discord'; channel: string }
export type Inbound = ConnectorSourceEvent & {
  key: string
  workspace: string
  actor: string
  roles?: string[]
  mentioned: boolean
  target?: ReplyTarget
  direct?: boolean
  url?: string
  thread: string
  placeKind: 'issue' | 'pull_request' | 'direct_message' | 'channel'
  occurred: number
}
export type Parsed =
  | { kind: 'challenge'; body: object }
  | { kind: 'ignored' }
  | { kind: 'revoke'; workspace: string; person?: string }
  | { kind: 'event'; event: Inbound }
const ignore: Parsed = { kind: 'ignored' }
const ident = z.string().regex(/^[\w.-]{1,128}$/)
const person = z.object({
  id: z.union([ident, z.number().int().positive()]).transform(String),
  name: z.string().optional(),
  login: z.string().optional(),
  username: z.string().optional(),
  bot: z.boolean().optional(),
  type: z.string().optional()
})
const bounded = z.string().max(100000)
const slackEvent = z.object({
  type: z.string(),
  user: ident.optional(),
  ts: ident.optional(),
  thread_ts: ident.optional(),
  channel: ident.optional(),
  channel_type: z.string().optional(),
  bot_id: z.string().optional(),
  subtype: z.string().optional(),
  text: bounded.optional(),
  item: z.object({ channel: ident, ts: ident }).optional(),
  reaction: z.string().optional(),
  item_user: ident.optional()
})
function slack(s: Service, h: Headers, raw: Buffer): Parsed {
  const cfg = s.providers.slack!,
    time = h.get('x-slack-request-timestamp') ?? ''
  const signature = createHmac('sha256', cfg.signingSecret)
    .update(`v0:${time}:`)
    .update(raw)
    .digest('hex')
  requireThat(
    Math.abs(Number(time) * 1000 - Date.now()) <= 5 * minute &&
      equal('v0=' + signature, h.get('x-slack-signature') ?? ''),
    403,
    'invalid_event'
  )
  const body = JSON.parse(raw.toString())
  if (body.type === 'url_verification')
    return { kind: 'challenge', body: { challenge: z.string().parse(body.challenge) } }
  const team = ident.parse(body.team_id)
  requireThat(slackTeams(s).includes(team) && body.api_app_id === cfg.appId, 403, 'wrong_workspace')
  if (body.event?.type === 'app_uninstalled' || body.event?.type === 'tokens_revoked')
    return { kind: 'revoke', workspace: team }
  if (!['message', 'app_mention', 'reaction_added'].includes(body.event?.type)) return ignore
  const e = slackEvent.parse(body.event),
    reaction = e.type === 'reaction_added'
  if (!e.user || e.bot_id || e.subtype) return ignore
  const channel = e.channel ?? e.item?.channel,
    thread = e.thread_ts ?? e.ts ?? e.item?.ts
  if (!channel || !thread) return ignore
  const direct = e.channel_type === 'im',
    mentioned = direct || e.type === 'app_mention'
  return {
    kind: 'event',
    event: {
      source: 'slack',
      workspace: team,
      key: !reaction && e.ts ? channel + ':' + e.ts : ident.parse(body.event_id),
      event: reaction ? 'reaction' : mentioned ? 'mentioned' : 'message',
      actorId: e.user,
      actor: e.user,
      in: channel,
      inRef: `slack:${team}:${channel}`,
      subject: thread,
      itemAuthorId: e.item_user,
      text: e.text ?? e.reaction ?? '',
      mentioned,
      direct,
      target: { source: 'slack', channel, thread },
      thread: channel + ':' + thread,
      placeKind: direct ? 'direct_message' : 'channel',
      occurred: Number(time) * 1000
    }
  }
}
function github(s: Service, h: Headers, raw: Buffer): Parsed {
  const cfg = s.providers.github!
  requireThat(authentic('github', cfg.signingSecret, raw, h), 403, 'invalid_event')
  const data = JSON.parse(raw.toString()),
    workspace = String(data.installation?.id),
    kind = h.get('x-github-event')
  if (kind === 'ping') return ignore
  if (!cfg.installations.includes(workspace)) return ignore
  if (
    (kind === 'installation' && ['deleted', 'suspend'].includes(data.action)) ||
    (kind === 'installation_repositories' && data.action === 'removed')
  )
    return { kind: 'revoke', workspace }
  if (!data.repository || data.sender?.type !== 'User') return ignore
  const who = person.parse(data.sender),
    item = data.issue ?? data.pull_request
  const repo = z
      .string()
      .regex(/^[\w.-]+\/[\w.-]+$/)
      .parse(data.repository.full_name),
    repoId = String(z.number().int().positive().parse(data.repository.id))
  const name = kind + ':' + data.action
  const kinds: Record<string, string> = {
    'issues:opened': 'issue_opened',
    'issues:closed': 'issue_closed',
    'pull_request:opened': 'pr_opened',
    'pull_request:synchronize': 'pr_pushed',
    'pull_request:closed': item?.merged ? 'pr_merged' : 'pr_closed',
    'pull_request:ready_for_review': 'pr_ready',
    'pull_request:review_requested': 'review_requested',
    'issue_comment:created': 'comment',
    'pull_request_review_comment:created': 'review_comment',
    'pull_request_review:submitted': 'review',
    'workflow_run:completed': 'workflow_finished',
    'check_suite:completed': data.check_suite?.conclusion === 'success' ? 'ci_passed' : 'ci_failed',
    'deployment_status:created': 'deploy_finished',
    'dependabot_alert:created': 'security_alert'
  }
  const event = ['assigned', 'labeled'].includes(data.action) ? data.action : kinds[name]
  if (!event) return ignore
  const n = item ? z.number().int().positive().parse(item.number) : null
  const text = bounded.parse(
    data.comment?.body ??
      data.review?.body ??
      item?.body ??
      item?.title ??
      data.workflow_run?.name ??
      ''
  )
  const tag = '@' + cfg.slug,
    mentioned = new RegExp(`(?:^|\\s)${tag}(?=\\s|$|[:,])`, 'i').test(text)
  const key = ident.parse(h.get('x-github-delivery'))
  return {
    kind: 'event',
    event: {
      source: 'github',
      workspace,
      key,
      event,
      actorId: who.id,
      actor: who.login ?? who.id,
      in: repo,
      inRef: `github:${workspace}:${repoId}`,
      subject: n ? repo + '#' + n : undefined,
      subjectRef: n ? `github:${workspace}:${repoId}:${n}` : undefined,
      thread: repoId + ':' + (n ?? key),
      target: n ? { source: 'github', repo, repoId, number: n } : undefined,
      text,
      mentioned,
      placeKind: data.pull_request || item?.pull_request ? 'pull_request' : 'issue',
      occurred: Date.now(),
      label: data.label?.name,
      run: data.workflow_run?.id ? String(data.workflow_run.id) : undefined,
      url: item?.html_url
    }
  }
}
function linear(s: Service, h: Headers, raw: Buffer): Parsed {
  const cfg = s.providers.linear!
  requireThat(authentic('linear', cfg.signingSecret, raw, h), 403, 'invalid_event')
  const body = JSON.parse(raw.toString())
  requireThat(body.organizationId === cfg.workspaceId, 403, 'wrong_workspace')
  if (body.type === 'OAuthApp' && body.action === 'revoked')
    return { kind: 'revoke', workspace: cfg.workspaceId }
  if (
    !['Issue', 'Comment'].includes(body.type) ||
    !['create', 'update'].includes(body.action) ||
    !body.actor?.id ||
    body.actor.type === 'application'
  )
    return ignore
  const actor = person.parse(body.actor),
    data = body.data
  const issue = body.type === 'Comment' ? data.issue : data
  const issueId = ident.parse(data.issueId ?? issue?.id)
  const team =
    issue?.team?.key ?? issue?.identifier?.split('-')[0] ?? issue?.teamId ?? cfg.workspaceId
  const text = bounded.parse(data.body ?? data.description ?? data.title ?? '')
  const mentioned = text.includes(cfg.mention)
  const event = mentioned
    ? 'mentioned'
    : body.type === 'Comment'
      ? 'comment'
      : body.action === 'create'
        ? 'issue_created'
        : body.updatedFrom?.assigneeId !== undefined
          ? 'assigned'
          : body.updatedFrom?.stateId !== undefined
            ? 'issue_moved'
            : ''
  if (!event) return ignore
  return {
    kind: 'event',
    event: {
      source: 'linear',
      workspace: cfg.workspaceId,
      key: ident.parse(h.get('linear-delivery') ?? body.webhookId),
      event,
      actorId: actor.id,
      actor: actor.name ?? actor.id,
      in: team,
      inRef: issue?.teamId ? `linear:${cfg.workspaceId}:team:${issue.teamId}` : undefined,
      subject: issue?.identifier ?? issueId,
      projectRef: issue?.projectId
        ? `linear:${cfg.workspaceId}:project:${issue.projectId}`
        : undefined,
      thread: issueId,
      target: { source: 'linear', issue: issueId },
      text,
      mentioned,
      placeKind: 'issue',
      occurred: body.webhookTimestamp,
      url: body.url
    }
  }
}
function discord(s: Service, h: Headers, raw: Buffer): Parsed {
  const cfg = s.providers.discord!,
    time = h.get('x-signature-timestamp') ?? '',
    signature = h.get('x-signature-ed25519') ?? ''
  const key = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(cfg.publicKey, 'hex').toString('base64url') },
    format: 'jwk'
  })
  requireThat(
    Math.abs(Number(time) * 1000 - Date.now()) < 5 * minute &&
      verify(null, Buffer.concat([Buffer.from(time), raw]), key, Buffer.from(signature, 'hex')),
    401,
    'invalid_event'
  )
  const data = JSON.parse(raw.toString())
  requireThat(data.application_id === cfg.clientId, 403, 'wrong_application')
  if (data.type === 1) return { kind: 'challenge', body: { type: 1 } }
  if (data.type !== 2 || data.data?.name !== 'ask') return ignore
  const workspace = data.guild_id ?? 'discord.com'
  if (workspace !== 'discord.com' && !cfg.guilds.includes(workspace)) return ignore
  const actor = person.parse(data.member?.user ?? data.user)
  if (actor.bot) return ignore
  const channel = z
    .string()
    .regex(/^\d{17,20}$/)
    .parse(data.channel_id)
  const roles = z
    .array(ident)
    .parse(data.member?.roles ?? [])
    .filter((r) => r !== workspace)
    .map((v) => '&' + v)
  const options = z
    .array(z.object({ name: z.string(), value: z.string() }))
    .parse(data.data.options)
  const text = bounded.parse(options.find((o) => o.name === 'message')?.value)
  const direct = workspace === 'discord.com'
  return {
    kind: 'event',
    event: {
      source: 'discord',
      key: ident.parse(data.id),
      workspace,
      event: 'mentioned',
      actorId: actor.id,
      actor: actor.username ?? actor.id,
      roles,
      in: channel,
      inRef: `discord:${workspace}:${channel}`,
      text,
      mentioned: true,
      direct,
      thread: channel + ':' + actor.id,
      placeKind: direct ? 'direct_message' : 'channel',
      target: { source: 'discord', channel },
      occurred: Number(time) * 1000
    }
  }
}
export function parseEvent(s: Service, source: Source, h: Headers, raw: Buffer) {
  requireThat(s.providers[source], 404, 'not_installed')
  return { slack, github, linear, discord }[source](s, h, raw)
}
