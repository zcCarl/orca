import {
  canAskBot,
  matchesTrigger,
  ConnectorAccessRequestSchema,
  BARE_MENTION_TEXT,
  type ConnectorHelloRequest,
  type ConnectorBot
} from '@orca-cloud/connector-contract'
import {
  audit,
  day,
  digest,
  id,
  locked,
  minute,
  one,
  seal,
  type App,
  type DB,
  type Service,
  type SqlRow
} from '../core.js'
import { sourceSchema, nonce } from './platforms.js'
import { parseEvent, type Inbound, type ReplyTarget } from './platform-events.js'
import { enqueue, opKey } from './queue.js'
import { clearInstall, installed, readBinding } from './platform-store.js'
import { linearActor, revokeLinear } from './linear-install.js'
import { signal } from './identity.js'

async function askAccess(s: Service, tx: DB, row: SqlRow, event: Inbound, bot: ConnectorBot) {
  if (!['slack', 'linear'].includes(event.source)) return
  if (
    await one(
      tx,
      'SELECT 1 FROM cn_access WHERE iid=? AND person=? AND bot=? AND expires>?',
      row.iid,
      event.actorId,
      bot.id,
      Date.now()
    )
  )
    return
  const owner = await one(tx, 'SELECT email FROM accounts WHERE uid=?', row.uid)
  const rid = id(),
    code = nonce(),
    created = Date.now(),
    expires = created + 7 * day
  const request = ConnectorAccessRequestSchema.parse({
    requestId: rid,
    botId: bot.id,
    source: event.source,
    workspaceId: event.workspace,
    workspaceName: row.name,
    requester: { id: event.actorId, name: event.actor, handle: event.actor, detail: event.actorId },
    createdAt: created,
    expiresAt: expires
  })
  await tx.query(
    'INSERT INTO cn_access(rid,iid,host,bot,person,request,digest,created,expires) VALUES(?,?,?,?,?,?,?,?,?)',
    [
      rid,
      row.iid,
      row.host,
      bot.id,
      event.actorId,
      JSON.stringify(request),
      digest(code),
      created,
      expires
    ]
  )
  const count = await one(
    tx,
    "SELECT count(*) AS n FROM audit WHERE actor=? AND action='connector_access' AND at_ms>?",
    row.uid,
    created - 60 * minute
  )
  if (Number(count?.n) < 20) {
    const mail = {
      to: owner?.email,
      subject: 'Orca Bot 访问申请',
      text: `请在 Orca 中核对申请人的平台身份。\norca-${s.namespace}://bot/access-request?t=${code}`
    }
    await tx.query('INSERT INTO mail_queue(mid,payload,available,expires) VALUES(?,?,?,?)', [
      rid,
      seal(s, rid, JSON.stringify(mail)),
      created,
      expires
    ])
  }
  await audit(tx, row.uid, 'connector_access', rid)
  await signal(tx, String(row.host))
}
async function threadTarget(
  s: Service,
  tx: DB,
  row: SqlRow,
  thread: string,
  bot: string,
  actor: string,
  target: ReplyTarget
) {
  await tx.query(
    'INSERT INTO cn_threads(thread,iid,host,bot,source,target,actor,updated) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(thread) DO UPDATE SET updated=excluded.updated',
    [
      thread,
      row.iid,
      row.host,
      bot,
      target.source,
      seal(s, thread, JSON.stringify(target)),
      actor,
      Date.now()
    ]
  )
}
function promptFor(s: Service, event: Inbound, row: SqlRow) {
  const marker =
    event.source === 'github'
      ? '@' + s.providers.github!.slug
      : event.source === 'slack'
        ? '<@' + row.bot_user + '>'
        : event.source === 'linear'
          ? s.providers.linear!.mention
          : ''
  const original = event.text ?? ''
  return (marker ? original.replace(marker, '') : original).trim()
}
async function dispatch(s: Service, tx: DB, row: SqlRow, event: Inbound, allowAsk: boolean) {
  const host = String(row.host)
  const machine = await one(
    tx,
    `SELECT h.* FROM cn_hosts h JOIN sessions ss ON ss.sid=h.sid JOIN profiles p ON p.pid=ss.pid WHERE h.host=? AND h.uid=? AND h.oid=? AND p.oid=h.oid AND ss.until_ms>?`,
    host,
    row.uid,
    row.oid,
    Date.now()
  )
  if (!machine || event.actorId === row.bot_user) return false
  const hello: ConnectorHelloRequest = JSON.parse(String(machine.hello))
  if (!hello.sources.includes(event.source)) return false
  const bots = (hello.bots ?? []).filter(
    (b) =>
      !b.paused &&
      b.sharedAppWorkspaces?.some(
        (w) => w.source === event.source && w.workspaceId === event.workspace
      )
  )
  const raw = promptFor(s, event, row)
  const named = bots.find((b) => b.handle && raw.split(/[\s,:]+/)[0]?.toLowerCase() === b.handle)
  const selected = named ?? bots.find((b) => b.id === row.bot)
  const owner = String(row.person),
    isOwner = event.actorId === owner
  const via = await one(
    tx,
    `SELECT l.uid FROM cn_links l JOIN members m ON m.oid=l.oid AND m.uid=l.uid JOIN accounts a ON a.uid=l.uid WHERE l.oid=? AND l.source=? AND l.person=? AND l.workspace=? AND a.disabled=0`,
    row.oid,
    event.source,
    event.actorId,
    event.source === 'github'
      ? 'github.com'
      : event.source === 'discord'
        ? 'discord.com'
        : event.workspace
  )
  const topic = 'install:' + row.iid
  let accepted = false
  for (const bot of bots) {
    const workspace = bot.sharedAppWorkspaces!.find(
      (w) => w.source === event.source && w.workspaceId === event.workspace
    )!
    const shared =
      via &&
      (await one(
        tx,
        "SELECT recipient FROM cn_shares WHERE host=? AND bot=? AND recipient=? AND status='open'",
        host,
        bot.id,
        via.uid
      ))
    const allowed = canAskBot(
      {
        ownerUserId: owner,
        members: workspace.members,
        sharedAccountIds: shared ? [String(shared.recipient)] : []
      },
      event.actorId,
      via ? [String(via.uid)] : [],
      event.roles
    )
    const thread = opKey(row.iid, host, bot.id, event.thread)
    const prev = await one(tx, 'SELECT * FROM cn_threads WHERE thread=?', thread)
    const addressed = event.mentioned && selected === bot
    if (addressed && !allowed && allowAsk) await askAccess(s, tx, row, event, bot)
    if (
      allowAsk &&
      allowed &&
      event.target &&
      (addressed ||
        (!event.mentioned && prev?.linked && ['comment', 'message'].includes(event.event)))
    ) {
      const message =
        (named ? raw.slice(named.handle!.length).replace(/^[\s:,]+/, '') : raw) || BARE_MENTION_TEXT
      const asker = {
        userId: event.actorId,
        name: event.actor.slice(0, 200),
        role: isOwner ? 'owner' : 'member',
        place: { kind: event.placeKind, id: event.in },
        text: message,
        context: [],
        url: event.url,
        viaAccount: shared ? via?.uid : undefined
      }
      const fields = prev
        ? { kind: 'send', text: message }
        : {
            kind: 'start',
            placeId: Buffer.from(
              JSON.stringify([event.direct && isOwner ? 'bot-chat' : 'bot', bot.id])
            ).toString('base64url'),
            agent: bot.agent,
            prompt: message
          }
      await threadTarget(s, tx, row, thread, bot.id, event.actorId, event.target)
      await enqueue(
        s,
        tx,
        host,
        topic,
        opKey('ask', row.iid, event.key, bot.id),
        { source: event.source, externalId: thread },
        {
          ...fields,
          asker,
          mentioned: addressed || undefined,
          bareMention: message === BARE_MENTION_TEXT || undefined,
          askedAt: event.occurred
        }
      )
      accepted = true
    }
    if (!hello.features.includes('trigger')) continue
    for (const rule of hello.triggers ?? []) {
      if (rule.source === 'webhook' || rule.botId !== bot.id || rule.source !== event.source)
        continue
      if (event.source === 'github' && isOwner && !rule.fromOwner) continue
      if (
        !matchesTrigger(
          rule,
          rule.event === 'mentioned' && addressed ? { ...event, event: 'mentioned' } : event,
          { ownerUserId: owner, botUserId: String(row.bot_user) }
        )
      )
        continue
      const tid = opKey('automation', row.iid, event.key, bot.id, rule.id)
      const inThread = rule.inThread && event.target ? true : undefined
      if (inThread) await threadTarget(s, tx, row, tid, bot.id, event.actorId, event.target!)
      const what = {
        key: event.key,
        actorId: event.actorId,
        actor: event.actor.slice(0, 200),
        occurredAt: event.occurred,
        fromOwner: isOwner || undefined,
        viaAccount: shared ? via?.uid : undefined,
        onOwnerMessage: event.itemAuthorId === owner || undefined,
        place: event.in.slice(0, 200),
        subject: event.subject?.slice(0, 256),
        text: event.text?.slice(0, 4096),
        url: event.url
      }
      await enqueue(
        s,
        tx,
        host,
        topic,
        tid,
        { source: event.source, externalId: tid },
        {
          kind: 'trigger',
          triggerId: rule.id,
          automationId: rule.automationId,
          botId: bot.id,
          inThread,
          event: what
        },
        Math.min(day, Math.max(5, rule.graceMinutes) * minute)
      )
    }
  }
  return accepted
}
export function ingressRoutes(app: App, s: Service) {
  app.post('/events/:source', async (c) => {
    const source = sourceSchema.parse(c.req.param('source'))
    const raw = Buffer.from(await c.req.arrayBuffer())
    const parsed = parseEvent(s, source, c.req.raw.headers, raw)
    if (parsed.kind === 'challenge') return c.json(parsed.body)
    if (parsed.kind === 'ignored') return c.body(null, 204)
    const org = s.providers[source]!.orgId
    const answer = await locked(s.db, async (tx) => {
      const workspace = parsed.kind === 'event' ? parsed.event.workspace : parsed.workspace
      const rows = await tx.query(`${installed} AND i.source=? AND i.workspace=? AND l.oid=?`, [
        source,
        workspace,
        org
      ])
      if (parsed.kind === 'revoke') {
        if (source === 'linear' && !parsed.person) await revokeLinear(s, tx)
        for (const row of rows)
          if (!parsed.person || row.person === parsed.person) await clearInstall(tx, row.iid)
        return false
      }
      const event = parsed.event
      if (source === 'linear' && !(await linearActor(s, tx))) return false
      if (
        event.source === 'slack' &&
        event.event === 'message' &&
        rows.some((r) => event.text?.includes('<@' + r.bot_user + '>'))
      ) {
        event.event = 'mentioned'
        event.mentioned = true
      }
      const eventKey = opKey(org, source, workspace, event.key)
      if (await one(tx, 'SELECT 1 FROM cn_events WHERE event_key=?', eventKey)) return true
      await tx.query('INSERT INTO cn_events(event_key,source,created) VALUES(?,?,?)', [
        eventKey,
        source,
        Date.now()
      ])
      const applicable = rows.filter((r) => {
        if (!r.host || !r.bot || !r.joined) return false
        if (source === 'discord' && r.bot_user !== s.providers.discord?.clientId) return false
        if (event.target?.source === 'github') {
          const { repoId, repo } = event.target
          return readBinding(s, r).repos?.some(
            (item) => item.id === repoId && item.fullName === repo
          )
        }
        return (
          source !== 'github' || readBinding(s, r).repos?.some((item) => item.fullName === event.in)
        )
      })
      // A linked Discord user's cleared default must not select another user's only remaining route.
      const hasDiscordRoute =
        source === 'discord' && rows.some((row) => row.person === event.actorId)
      const primary =
        applicable.find((r) => r.person === event.actorId) ??
        (!hasDiscordRoute && applicable.length === 1 ? applicable[0] : undefined)
      let routed = false
      for (const row of applicable)
        if (await dispatch(s, tx, row, event, row === primary)) routed = true
      return routed
    })
    if (source === 'discord')
      return c.json({
        type: 4,
        data: { content: answer ? '已提交给主机。' : '没有可用的授权 Bot。', flags: 64 }
      })
    return c.json({ ok: true })
  })
}
