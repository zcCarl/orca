import { randomBytes } from 'node:crypto'
import {
  WEBHOOK_ROUTES as paths,
  WEBHOOK_RUN_CAPS as caps,
  WebhookCallStartRequestSchema,
  WebhookMintRequestSchema,
  WebhookStateRequestSchema,
  WebhookRevealRequestSchema,
  WebhookRotateRequestSchema,
  WebhookSecretRequestSchema,
  WebhookSampleRequestSchema,
  webhookActorId,
  webhookCallSubject,
  matchesWebhookCall,
  type WebhookEnvelope,
  type ConnectorHelloRequest,
  type WebhookAdapterId
} from '@orca-cloud/connector-contract'
import {
  audit,
  digest,
  equal,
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
  type Service,
  type SqlRow
} from '../core.js'
import { connector } from './identity.js'
import { enqueue, checkHost, opKey } from './queue.js'
import { authentic, envelope } from './webhook-signatures.js'
import {
  operation,
  hookView,
  cancelHook,
  removeHook,
  rawRule,
  hookId,
  mintKey
} from './hook-store.js'

async function count(tx: DB, hook: unknown, kind: string) {
  await tx.query(
    'INSERT INTO cn_counts(hook,bucket,kind,n) VALUES(?,?,?,1) ON CONFLICT(hook,bucket,kind) DO UPDATE SET n=cn_counts.n+1',
    [hook, Math.floor(Date.now() / minute) * minute, kind]
  )
}
async function admit(
  s: Service,
  tx: DB,
  row: SqlRow,
  receipt: string,
  body: WebhookEnvelope,
  sample = false
) {
  const hook = String(row.hook),
    rule = rawRule(row)
  const previous = await one(tx, 'SELECT cid FROM cn_calls WHERE receipt=?', receipt)
  if (previous) {
    await count(tx, hook, 'duplicate')
    return { status: 'duplicate', callId: String(previous.cid) }
  }
  const view = { headers: body.headers, body: body.body.value }
  const callId = 'call_' + randomBytes(10).toString('hex'),
    now = Date.now()
  const status =
    !rule || row.state !== 'live'
      ? 'paused'
      : !sample && !matchesWebhookCall(rule, view)
        ? 'ignored'
        : 'queued'
  if (sample) requireThat(status === 'queued', 409, 'webhook_not_live')
  let did: string | null = null
  if (status === 'queued' && rule) {
    const subject = webhookCallSubject(rule, view)
    const result = await enqueue(
      s,
      tx,
      String(row.host),
      'hook:' + hook,
      opKey('call', callId),
      { source: 'webhook', externalId: callId },
      {
        kind: 'trigger',
        botId: row.bot,
        automationId: row.automation,
        triggerId: rule.id,
        event: {
          key: callId,
          actorId: webhookActorId(hook),
          occurredAt: now,
          subject,
          webhook: { callId, epoch: row.epoch, hostGen: 1, sample: sample || undefined }
        }
      }
    )
    did = result.did
  }
  await tx.query(
    `INSERT INTO cn_calls(cid,hook,uid,host,epoch,did,receipt,received,sample,envelope,state) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    [
      callId,
      hook,
      row.uid,
      row.host,
      row.epoch,
      did,
      receipt,
      now,
      Number(sample),
      did ? seal(s, callId, JSON.stringify(body)) : null,
      status
    ]
  )
  return { callId, status }
}
function eventId(h: Headers, adapter: unknown, bytes: Buffer) {
  const supplied = h.get('idempotency-key')
  if (!adapter) return supplied || id()
  const bodyHash = digest(bytes)
  return adapter === 'github'
    ? (h.get('x-github-delivery') ?? bodyHash)
    : adapter === 'standard'
      ? (h.get('webhook-id') ?? bodyHash)
      : bodyHash
}
export function webhookRoutes(app: App, s: Service) {
  app.post('/hooks/:hook/:key?', async (c) => {
    const bytes = Buffer.from(await c.req.arrayBuffer()),
      h = c.req.raw.headers
    const key = c.req.param('key') ?? /^Bearer (\S+)$/.exec(h.get('authorization') ?? '')?.[1] ?? ''
    const hook = c.req.param('hook')
    return locked(s.db, async (tx) => {
      const row = await one(
        tx,
        `SELECT k.* FROM cn_hooks k JOIN cn_hosts m ON m.host=k.host JOIN sessions ss ON ss.sid=m.sid JOIN profiles p ON p.pid=ss.pid JOIN accounts a ON m.uid=a.uid WHERE k.hook=? AND a.disabled=0 AND ss.until_ms>? AND COALESCE(p.oid,'')=m.oid`,
        hook,
        Date.now()
      )
      if (!row) return c.json({ error: 'not_found' }, 404)
      const valid =
        equal(open(s, hook, row.secret), key) ||
        (Number(row.until_ms) > Date.now() && equal(open(s, hook, row.previous), key))
      if (
        !valid ||
        (row.adapter &&
          !authentic(
            row.adapter as WebhookAdapterId,
            open(s, 'adapter:' + hook, row.signing),
            bytes,
            h
          ))
      ) {
        await count(tx, hook, 'refused')
        return c.json({ error: 'not_found' }, 404)
      }
      const recent = await one(
        tx,
        `SELECT COUNT(*) AS n FROM cn_calls WHERE hook=? AND received>?`,
        hook,
        Date.now() - minute
      )
      if (Number(recent?.n) >= 120) {
        await count(tx, hook, 'over_budget')
        c.header('retry-after', '60')
        return c.json({ error: 'rate_limited' }, 429)
      }
      const receipt = opKey(hook, eventId(h, row.adapter, bytes))
      return c.json(await admit(s, tx, row, receipt, envelope(bytes, h)))
    })
  })
  app.post(paths.hooks, async (c) =>
    locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        machine = await checkHost(tx, p)
      const req = WebhookMintRequestSchema.parse(await c.req.json())
      return c.json(
        await operation(s, tx, p, opKey(p.host, req.operationId), opKey(req), async () => {
          const hello: ConnectorHelloRequest = JSON.parse(String(machine.hello))
          requireThat(
            hello.bots?.some((b) => b.id === req.botId),
            409,
            'bot_not_on_host'
          )
          const hooks = await tx.query('SELECT * FROM cn_hooks WHERE uid=?', [p.uid])
          requireThat(hooks.length < 100, 429, 'account_webhook_cap')
          const mine = hooks.filter((r) => r.host === p.host)
          requireThat(mine.length < 50, 429, 'host_webhook_cap')
          requireThat(
            !mine.some((r) => r.automation === req.automationId),
            409,
            'automation_has_webhook'
          )
          const minted = await one(
            tx,
            `SELECT count(*) AS n FROM audit WHERE actor=? AND action='mint_hook' AND at_ms>?`,
            p.uid,
            Date.now() - 60 * minute
          )
          requireThat(Number(minted?.n) < 100, 429, 'webhook_mint_rate')
          const hook = hookId()
          await tx.query(
            `INSERT INTO cn_hooks(hook,host,uid,bot,automation,created,state,secret) VALUES(?,?,?,?,?,?,'pending',?)`,
            [hook, p.host, p.uid, req.botId, req.automationId, Date.now(), seal(s, hook, mintKey())]
          )
          await audit(tx, p.uid, 'mint_hook', hook)
          return {
            hook,
            answer: await hookView(
              s,
              tx,
              (await one(tx, 'SELECT * FROM cn_hooks WHERE hook=?', hook))!
            )
          }
        })
      )
    })
  )
  app.get(paths.hooks, async (c) =>
    locked(s.db, async (tx) => {
      const p = await connector(tx, c),
        bot = c.req.query('botId'),
        hooks = []
      for (const row of await tx.query('SELECT * FROM cn_hooks WHERE host=?', [p.host]))
        if (!bot || row.bot === bot) hooks.push(await hookView(s, tx, row))
      return c.json({ hooks })
    })
  )
  const root = paths.hook(':hook')
  for (const [verb, action] of [
    ['GET', ''],
    ['GET', '/calls'],
    ['DELETE', ''],
    ['PUT', '/state'],
    ['POST', '/reveal'],
    ['POST', '/rotate'],
    ['PUT', '/secret'],
    ['POST', '/sample']
  ] as const) {
    app.on(verb, root + action, async (c) =>
      locked(s.db, async (tx) => {
        const p = await connector(tx, c),
          hook = text.parse(c.req.param('hook'))
        const row = await one(tx, 'SELECT * FROM cn_hooks WHERE hook=? AND host=?', hook, p.host)
        if (verb === 'DELETE') {
          if (row) {
            await removeHook(tx, row)
            await audit(tx, p.uid, 'remove_hook', hook)
          }
          return c.body(null, 204)
        }
        requireThat(row, 404, 'webhook_not_found')
        if (action === '/calls') {
          const calls = await tx.query(
            'SELECT * FROM cn_calls WHERE hook=? ORDER BY received DESC LIMIT 100',
            [hook]
          )
          const counts = await tx.query(
            'SELECT * FROM cn_counts WHERE hook=? ORDER BY bucket DESC LIMIT 100',
            [hook]
          )
          return c.json({
            calls: [
              ...calls.map((r) => ({
                kind: 'call',
                callId: r.cid,
                receivedAt: Number(r.received),
                state: r.state,
                sample: r.sample ? true : undefined,
                runId: r.run ?? undefined
              })),
              ...counts.map((r) => ({ kind: r.kind, minute: Number(r.bucket), count: Number(r.n) }))
            ]
          })
        }
        if (verb === 'GET') return c.json(await hookView(s, tx, row))
        const body = await c.req.json()
        if (action === '/reveal') {
          WebhookRevealRequestSchema.parse(body)
          await audit(tx, p.uid, 'reveal_hook', hook)
          return c.json({ key: open(s, hook, row.secret) })
        }
        const key = opKey(p.host, text.parse(body.operationId))
        return c.json(
          await operation(s, tx, p, key, opKey(hook, action, body), async () => {
            await audit(tx, p.uid, 'webhook' + action, hook)
            if (action === '/state') {
              const { state } = WebhookStateRequestSchema.parse(body)
              if (state === 'paused' && row.state !== 'paused') await cancelHook(tx, row)
              await tx.query('UPDATE cn_hooks SET state=? WHERE hook=?', [
                state === 'live' && !row.rule ? 'pending' : state,
                hook
              ])
              return {
                hook,
                answer: await hookView(
                  s,
                  tx,
                  (await one(tx, 'SELECT * FROM cn_hooks WHERE hook=?', hook))!
                )
              }
            }
            if (action === '/rotate') {
              const { stopNow } = WebhookRotateRequestSchema.parse(body)
              const cancelledCalls = stopNow ? await cancelHook(tx, row) : 0
              await tx.query(
                'UPDATE cn_hooks SET previous=?,until_ms=?,secret=?,generation=generation+1 WHERE hook=?',
                [
                  stopNow ? null : row.secret,
                  stopNow ? null : Date.now() + 10 * minute,
                  seal(s, hook, mintKey()),
                  hook
                ]
              )
              return { hook, answer: { cancelledCalls } }
            }
            if (action === '/secret') {
              const { adapter, generate, secret } = WebhookSecretRequestSchema.parse(body)
              requireThat(!!generate !== !!secret, 400, 'secret_required')
              const value =
                secret ??
                (adapter === 'standard' ? 'whsec_' + randomBytes(32).toString('base64') : id())
              await tx.query('UPDATE cn_hooks SET adapter=?,signing=? WHERE hook=?', [
                adapter,
                seal(s, 'adapter:' + hook, value),
                hook
              ])
              return { hook, answer: { secret: generate ? value : undefined } }
            }
            WebhookSampleRequestSchema.parse(body)
            const { callId } = await admit(
              s,
              tx,
              row,
              key,
              envelope(
                Buffer.from('{"sample":true}'),
                new Headers({ 'content-type': 'application/json' })
              ),
              true
            )
            return { hook, answer: { callId } }
          })
        )
      })
    )
  }
  for (const action of ['envelope', 'start'] as const)
    app.on(action === 'start' ? 'POST' : 'GET', paths[action](':cid'), async (c) =>
      locked(s.db, async (tx) => {
        const p = await connector(tx, c),
          cid = text.parse(c.req.param('cid'))
        const call = await one(
          tx,
          'SELECT a.* FROM cn_calls a JOIN cn_hooks h ON a.hook=h.hook AND a.epoch=h.epoch WHERE a.cid=? AND a.host=?',
          cid,
          p.host
        )
        requireThat(call, 404, 'webhook_not_found')
        if (action === 'envelope') {
          requireThat(call.envelope, 410, 'settled')
          return c.json(JSON.parse(open(s, cid, call.envelope)))
        }
        const { runId } = WebhookCallStartRequestSchema.partial({ runId: true }).parse(
          await c.req.json()
        )
        if (call.started) {
          if (runId && call.run !== runId)
            return c.json({ error: 'started_for_another_run', runId: call.run }, 409)
          return c.json({ started: true, runId: call.run })
        }
        requireThat(
          ['queued', 'delivered', 'waiting_capacity'].includes(String(call.state)) &&
            Number(call.received) > Date.now() - 24 * 60 * minute,
          409,
          'settled'
        )
        const hour = 60 * minute,
          now = Date.now()
        const runs = await tx.query(
          'SELECT hook,started FROM cn_calls WHERE uid=? AND started>? ORDER BY started',
          [p.uid, now - hour]
        )
        const own = runs.filter((r) => r.hook === call.hook)
        if (runs.length >= caps.account || own.length >= caps.hookDefault) {
          await tx.query("UPDATE cn_calls SET state='waiting_capacity' WHERE cid=?", [cid])
          return c.json({
            started: false,
            retryAt:
              hour +
              Math.max(
                runs.length >= caps.account ? Number(runs[0]?.started) : 0,
                own.length >= caps.hookDefault ? Number(own[0]?.started) : 0
              )
          })
        }
        const run = runId ?? id()
        await tx.query("UPDATE cn_calls SET state='started',started=?,run=? WHERE cid=?", [
          now,
          run,
          cid
        ])
        return c.json({ started: true, runId: run })
      })
    )
}
