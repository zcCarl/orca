import {
  ConnectorEventsRequestSchema,
  ConnectorReplyRequestSchema,
  ConnectorBotLinearCommentRequestSchema,
  ConnectorBotPostRequestSchema,
  redactWebhookKeys,
  type ConnectorConversation,
  type ConnectorEvent,
  type ConnectorHelloRequest
} from '@orca-cloud/connector-contract'
import {
  audit,
  day,
  digest,
  id,
  locked,
  minute,
  one,
  open,
  requireThat,
  seal,
  text,
  type DB,
  type App,
  type Service,
  type SqlRow
} from '../core.js'
import { connector, type Principal } from './identity.js'
import { opKey, checkHost } from './queue.js'
import {
  discord,
  gh,
  githubInstallation,
  json,
  linear,
  slackTeams,
  ProviderFailure,
  request,
  sourceSchema
} from './platforms.js'
import type { ReplyTarget } from './platform-events.js'
import { installed, readBinding, rejectLegacyPost } from './platform-store.js'
import { linearToken } from './linear-install.js'

async function queue(s: Service, tx: DB, row: SqlRow, key: string, body: string) {
  const operation = opKey(row.host, row.iid, key),
    now = Date.now()
  const existing = await one(tx, 'SELECT * FROM cn_outbox WHERE operation=?', operation)
  if (existing) {
    requireThat(existing.thread === row.thread, 409, 'operation_conflict')
    if (existing.state === 'posted') return { status: 'posted', messageId: existing.message }
    requireThat(!['failed', 'cancelled'].includes(String(existing.state)), 409, 'posting_refused')
    return { status: 'queued' }
  }
  requireThat(body.trim() && Buffer.byteLength(body) < 256 * 1024, 400, 'request_too_large')
  const count = await one(
    tx,
    'SELECT count(*) AS n FROM cn_outbox WHERE host=? AND created>?',
    row.host,
    now - minute
  )
  requireThat(Number(count?.n) < 240, 429, 'rate_limited')
  await tx.query(
    `INSERT INTO cn_outbox(operation,iid,host,thread,payload,created,available,state) VALUES(?,?,?,?,?,?,?,'queued')`,
    [
      operation,
      row.iid,
      row.host,
      row.thread,
      seal(s, operation, redactWebhookKeys(body)),
      now,
      now
    ]
  )
  return { status: 'queued' }
}
const channel = (tx: DB, p: Principal, c: ConnectorConversation) =>
  one(
    tx,
    'SELECT * FROM cn_threads WHERE host=? AND source=? AND thread=?',
    p.host,
    c.source,
    c.externalId
  )
async function update(s: Service, tx: DB, p: Principal, event: ConnectorEvent) {
  if (event.kind === 'snapshot') {
    for (const item of event.conversations)
      await tx.query(
        'UPDATE cn_threads SET linked=1,turn=?,updated=? WHERE host=? AND thread=? AND source=?',
        [
          item.turnId ?? null,
          Date.now(),
          p.host,
          item.conversation.externalId,
          item.conversation.source
        ]
      )
    return
  }
  const row = await channel(tx, p, event.conversation)
  if (!row) return
  const thread = row.thread
  if (event.kind === 'unlinked') {
    await tx.query('DELETE FROM cn_threads WHERE thread=?', [thread])
    return
  }
  if (event.kind === 'reply' && event.outcome === 'answered' && event.prose) {
    if (
      await one(
        tx,
        'SELECT 1 FROM cn_deliveries WHERE host=? AND did=? AND thread=?',
        p.host,
        event.answerDeliveryId,
        thread
      )
    )
      await queue(s, tx, row, 'answer:' + event.answerDeliveryId, event.prose)
  } else if (
    event.kind === 'turn-ended' &&
    !event.stateOnly &&
    event.origin === 'delivery' &&
    event.lastAssistantMessage
  ) {
    await queue(s, tx, row, 'turn:' + thread + ':' + event.turnId, event.lastAssistantMessage)
  }
  const turn = event.kind === 'turn-started' ? event.at : row.turn
  await tx.query('UPDATE cn_threads SET updated=?,linked=1,turn=?,activity=? WHERE thread=?', [
    Date.now(),
    turn,
    event.kind,
    thread
  ])
}
export function replyRoutes(app: App, s: Service) {
  app.post('/v1/connector/events', async (c) => {
    const req = ConnectorEventsRequestSchema.parse(await c.req.json())
    return locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        row = await checkHost(tx, p, req.helloRev)
      if (req.seq > Number(row.watermark)) {
        for (const event of req.events) await update(s, tx, p, event)
        await tx.query('UPDATE cn_hosts SET watermark=?,seen=? WHERE host=?', [
          req.seq,
          Date.now(),
          p.host
        ])
      }
      return c.body(null, 204)
    })
  })
  app.post('/v1/connector/replies', async (c) => {
    const req = ConnectorReplyRequestSchema.parse(await c.req.json())
    return locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        thread = await channel(tx, p, req.conversation)
      requireThat(thread, 403, 'not_this_hosts_thread')
      if (req.answerDeliveryId)
        requireThat(
          await one(
            tx,
            'SELECT 1 FROM cn_deliveries WHERE host=? AND thread=? AND did=?',
            p.host,
            thread.thread,
            req.answerDeliveryId
          ),
          403,
          'not_this_hosts_thread'
        )
      const key = req.answerDeliveryId ? 'answer:' + req.answerDeliveryId : 'reply:' + req.replyId
      const notes = req.review?.comments.map((r) => `${r.path}:${r.line} ${r.body}`).join('\n')
      return c.json(await queue(s, tx, thread, key, notes ? req.text + '\n' + notes : req.text))
    })
  })
  for (const source of ['slack', 'linear'] as const)
    app.post(
      '/v1/connector/bots/:bot/' + (source === 'slack' ? 'posts' : 'linear/comments'),
      async (c) =>
        locked(s.db, async (tx) => {
          const p = await connector(tx, c),
            bot = text.parse(c.req.param('bot'))
          const body =
            source === 'slack'
              ? ConnectorBotPostRequestSchema.parse(await c.req.json())
              : ConnectorBotLinearCommentRequestSchema.parse(await c.req.json())
          const options = await tx.query(
            `${installed} AND i.host=? AND i.bot=? AND i.source=? AND i.joined IS NOT NULL AND l.oid=? AND l.uid=? ORDER BY i.joined,l.created,i.iid`,
            [p.host, bot, source, p.oid, p.uid]
          )
          const candidates = options.filter(
            (r) =>
              source !== 'slack' ||
              (slackTeams(s).includes(String(r.workspace)) &&
                (!('teamId' in body) || !body.teamId || body.teamId === r.workspace))
          )
          requireThat(
            candidates.length === 1 ||
              (source === 'slack' && !('teamId' in body && body.teamId) && candidates.length > 0),
            409,
            'wrong_workspace'
          )
          const row = candidates[0]!,
            thread = opKey('post', row.iid, body.postId)
          const target: ReplyTarget =
            'issue' in body
              ? { source: 'linear', issue: body.issue }
              : { source: 'slack', channel: body.channelId }
          // A retry must not move to the next default workspace after an uninstall.
          const postKey = opKey('bot-post', p.oid, p.uid, p.host, bot, source, body.postId)
          const operation = opKey(p.host, row.iid, 'post:' + body.postId)
          const fingerprint = digest(
            JSON.stringify([
              row.iid,
              target,
              body.text,
              'turnFor' in body ? (body.turnFor ?? 'owner') : 'owner'
            ])
          )
          const receipt = await one(
            tx,
            'SELECT fingerprint FROM cn_bot_posts WHERE post_key=?',
            postKey
          )
          if (receipt) {
            requireThat(receipt.fingerprint === fingerprint, 409, 'operation_conflict')
            requireThat(
              await one(tx, 'SELECT 1 FROM cn_outbox WHERE operation=?', operation),
              409,
              'posting_refused'
            )
          } else {
            await rejectLegacyPost(tx, p.host, body.postId)
            const inserted = await tx.query(
              'INSERT INTO cn_bot_posts(post_key,operation,fingerprint,created) VALUES(?,?,?,?) ON CONFLICT DO NOTHING RETURNING post_key',
              [postKey, operation, fingerprint, Date.now()]
            )
            requireThat(inserted.length, 409, 'operation_conflict')
          }
          await tx.query(
            `INSERT INTO cn_threads(thread,iid,host,bot,source,target,actor,updated) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(thread) DO NOTHING`,
            [
              thread,
              row.iid,
              p.host,
              bot,
              source,
              seal(s, thread, JSON.stringify(target)),
              row.person,
              Date.now()
            ]
          )
          await queue(s, tx, { ...row, thread }, 'post:' + body.postId, body.text)
          return c.body(null, 204)
        })
    )
}
async function publish(
  s: Service,
  row: SqlRow,
  target: ReplyTarget,
  body: string,
  operation: string
) {
  requireThat(target.source === row.source, 403, 'wrong_workspace')
  switch (target.source) {
    case 'slack': {
      const token = readBinding(s, row).oauth
      requireThat(token && slackTeams(s).includes(String(row.workspace)), 403, 'not_installed')
      const result = await request(
        s,
        'https://slack.com/api/chat.postMessage',
        json(
          {
            channel: target.channel,
            thread_ts: target.thread,
            text: body,
            unfurl_links: false,
            unfurl_media: false
          },
          token
        )
      )
      if (!result.ok) throw new ProviderFailure(result.error === 'ratelimited' ? 429 : 422)
      return text.parse(result.ts)
    }
    case 'github': {
      requireThat(
        readBinding(s, row).repos?.some(
          (r) => r.fullName === target.repo && r.id === target.repoId
        ),
        403,
        'wrong_workspace'
      )
      const token = await githubInstallation(s, String(row.workspace), target.repoId)
      const result = await request(
        s,
        `${gh}/repos/${target.repo}/issues/${target.number}/comments`,
        json({ body }, token)
      )
      return text.parse(result.node_id)
    }
    case 'linear': {
      const cfg = s.providers.linear!
      requireThat(cfg.workspaceId === row.workspace, 403, 'wrong_workspace')
      const actorToken = await linearToken(s)
      let issue = target.issue
      if (/^[A-Za-z0-9]+-\d+$/.test(issue))
        issue = text.parse(
          (
            await linear(s, actorToken, 'query Issue($id:String!){issue(id:$id){id}}', {
              id: issue
            })
          ).issue.id
        )
      const result = await linear(
        s,
        actorToken,
        'mutation Post($issue:String!, $body:String!){commentCreate(input:{issueId:$issue,body:$body}){success comment{id}}}',
        { issue, body }
      )
      return text.parse(result.commentCreate.comment.id)
    }
    case 'discord': {
      const cfg = s.providers.discord!
      requireThat(
        row.workspace === 'discord.com' || cfg.guilds.includes(String(row.workspace)),
        403,
        'wrong_workspace'
      )
      const result = await request(s, `${discord}/channels/${target.channel}/messages`, {
        method: 'POST',
        headers: { authorization: 'Bot ' + cfg.botToken, 'content-type': 'application/json' },
        body: JSON.stringify({
          content: body,
          nonce: operation.slice(0, 24),
          enforce_nonce: true,
          allowed_mentions: { parse: [] }
        })
      })
      return text.parse(result.id)
    }
  }
}
export async function flushConnector(s: Service) {
  if (
    !(await one(
      s.db,
      "SELECT 1 FROM cn_outbox WHERE state IN ('sending','queued') AND available<=? LIMIT 1",
      Date.now()
    ))
  )
    return
  const job = await locked(s.db, async (tx) => {
    const now = Date.now()
    await tx.query(
      `UPDATE cn_outbox SET state='uncertain',lease=NULL WHERE state='sending' AND available<?`,
      [now]
    )
    const item = await one(
      tx,
      `SELECT o.* FROM cn_outbox o WHERE o.state='queued' AND o.available<=? AND NOT EXISTS(SELECT 1 FROM cn_outbox b WHERE o.thread=b.thread AND b.state IN ('queued','sending','uncertain') AND (b.created<o.created OR (b.created=o.created AND b.operation<o.operation))) ORDER BY o.created,o.operation LIMIT 1`,
      now
    )
    if (!item) return null
    const operation = String(item.operation),
      lease = id()
    const install = await one(tx, `${installed} AND i.iid=? AND i.joined IS NOT NULL`, item.iid)
    const thread = await one(
      tx,
      'SELECT * FROM cn_threads WHERE thread=? AND iid=? AND host=?',
      item.thread,
      item.iid,
      item.host
    )
    const machine = await one(
      tx,
      `SELECT h.* FROM cn_hosts h JOIN sessions ss ON h.sid=ss.sid JOIN profiles p ON p.pid=ss.pid WHERE h.host=? AND p.oid=h.oid AND ss.until_ms>?`,
      item.host,
      now
    )
    const hello: ConnectorHelloRequest | undefined = machine
      ? JSON.parse(String(machine.hello))
      : undefined
    const bot = hello?.bots?.find((b) => b.id === thread?.bot && !b.paused)
    if (
      !install ||
      !thread ||
      !machine ||
      !bot ||
      install.uid !== machine.uid ||
      install.oid !== machine.oid ||
      install.oid !== s.providers[sourceSchema.parse(install.source)]?.orgId ||
      !bot.sharedAppWorkspaces?.some(
        (w) => w.source === install.source && w.workspaceId === install.workspace
      ) ||
      Number(item.created) < now - day
    ) {
      await tx.query("UPDATE cn_outbox SET state='cancelled',payload='' WHERE operation=?", [
        operation
      ])
      return null
    }
    const target: ReplyTarget = JSON.parse(open(s, String(item.thread), thread.target))
    await tx.query(
      `UPDATE cn_outbox SET lease=?,attempts=attempts+1,state='sending',available=? WHERE operation=?`,
      [lease, now + minute, operation]
    )
    return {
      operation,
      lease,
      install,
      target,
      body: open(s, operation, item.payload),
      attempt: Number(item.attempts) + 1
    }
  })
  if (!job) return
  let message: string | null = null,
    state = 'posted',
    available = Date.now()
  try {
    message = await publish(s, job.install, job.target, job.body, job.operation)
  } catch (err) {
    if (err instanceof ProviderFailure && err.status === 429 && job.attempt < 8) {
      state = 'queued'
      available += 1000 * err.deferredSeconds
    } else
      state =
        err instanceof ProviderFailure && err.status >= 400 && err.status < 500
          ? 'failed'
          : 'uncertain'
  }
  await locked(s.db, async (tx) => {
    await tx.query(
      "UPDATE cn_outbox SET state=?,message=?,available=?,payload=CASE WHEN ?='posted' THEN '' ELSE payload END WHERE operation=? AND lease=? AND state='sending'",
      [state, message, available, state, job.operation, job.lease]
    )
    await audit(tx, job.install.uid, 'connector_post_' + state, job.operation)
  })
}
