import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { id } from '../../apps/private-api/dist/core.js'
import { flushConnector } from '../../apps/private-api/dist/connector/replies.js'
import {
  ConnectorLinksResponseSchema,
  CONNECTOR_WAKE_FRAME,
  CONNECTOR_SHARES_CHANGED_FRAME
} from '../../packages/connector-contract/dist/index.js'

async function afterReconnect(base, token, receive) {
  const url = new URL('/v1/connector/wake', base)
  assert.equal(url.hostname, '127.0.0.1')
  url.protocol = 'ws:'
  const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } })
  const signal = AbortSignal.timeout(6000)
  try {
    for (;;) {
      const [data, binary] = await once(socket, 'message', { signal })
      assert.equal(binary, false)
      const frame = data.toString()
      if (frame === CONNECTOR_WAKE_FRAME) {
        return await receive()
      }
      assert.equal(frame, CONNECTOR_SHARES_CHANGED_FRAME)
    }
  } finally {
    socket.terminate()
  }
}

export async function verifyPlatformDelivery({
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
  setFailure
}) {
  const event = {
    slack: {
      type: 'event_callback',
      api_app_id: 'A1',
      team_id: team,
      event_id: id(),
      event: {
        type: 'app_mention',
        channel: 'C1',
        ts: '123.1',
        text: '<@U2> example',
        user: 'U1'
      }
    },
    github: {
      action: 'created',
      installation: { id: 123 },
      sender: { id: 111, type: 'User', login: 'alice' },
      repository: { id: 222, full_name: 'local/example' },
      issue: { number: 7 },
      comment: { body: '@private-app example' }
    },
    linear: {
      type: 'Comment',
      action: 'create',
      organizationId: org,
      webhookTimestamp: Date.now(),
      data: { issueId: 'I1', body: '@private-app example' },
      actor: { id: 'L1', name: 'Alice' }
    },
    discord: {
      application_id: providers.discord.clientId,
      type: 2,
      id: '523456789012345678',
      member: { user: { id: user, username: 'alice' } },
      data: { name: 'ask', options: [{ name: 'message', value: 'example' }] },
      channel_id: channel,
      guild_id: guild
    }
  }[source]
  const headers = auth(source, event)
  const send = () => call(`/events/${source}`, 'POST', event, null, 200, headers)
  await Promise.all([send(), send()])
  if (source === 'slack') {
    const copy = { ...event, event_id: id(), event: { ...event.event, type: 'message' } }
    await call('/events/slack', 'POST', copy, null, 200, auth('slack', copy))
  }
  const pending = await service.db.query(
    "SELECT did,attempts,payload FROM cn_deliveries WHERE source=? AND state='queued'",
    [source]
  )
  assert.equal(pending.length, 1, source)
  assert.equal(Number(pending[0].attempts), 0)
  assert.ok(pending[0].payload && !pending[0].payload.includes('example'))
  await say()
  const start = await afterReconnect(base, wakeToken, () => take('start'))
  assert.equal(start.deliveryId, pending[0].did)
  const [settled] = await service.db.query(
    'SELECT state,attempts,payload FROM cn_deliveries WHERE did=?',
    [start.deliveryId]
  )
  assert.equal(settled.state, 'done')
  assert.equal(Number(settled.attempts), 1)
  assert.equal(settled.payload, null)
  assert.equal(start.prompt, 'example')
  assert.equal(start.conversation.source, source)
  assert.deepEqual(JSON.parse(Buffer.from(start.placeId, 'base64url').toString()), ['bot', botId])
  assert.equal((await poll()).deliveries.length, 0)
  const before = posted.length
  const message = {
    v: 1,
    replyId: id(),
    conversation: start.conversation,
    turnId: Date.now(),
    answerDeliveryId: start.deliveryId,
    text: 'result'
  }
  const reply = () => call(`${prefix}replies`, 'POST', message)
  await reply()
  await reply()
  const batch = {
    v: 2,
    helloRev: revision(),
    seq: 0,
    events: [
      {
        kind: 'reply',
        conversation: start.conversation,
        deliveryIds: [start.deliveryId],
        answerDeliveryId: start.deliveryId,
        outcome: 'answered',
        prose: 'result'
      }
    ]
  }
  await call(`${prefix}events`, 'POST', batch, token, 204)
  await Promise.all([flushConnector(service), flushConnector(service)])
  assert.equal(posted.length, before + 1)
  assert.equal((await reply()).status, 'posted')
  const link = ConnectorLinksResponseSchema.parse(await call(`${prefix}links`)).links.find(
    (r) => r.source === source
  )
  const second = { ...message, replyId: id(), answerDeliveryId: undefined }
  await call(`${prefix}replies`, 'POST', second)
  setFailure(true)
  try {
    await flushConnector(service)
    await flushConnector(service)
  } finally {
    setFailure(false)
  }
  assert.equal(posted.length, before + 2)
  const review = '/v1/web/admin/deliveries'
  const { rows } = await api(review)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].state, 'uncertain')
  assert.equal(rows[0].canRetry, false)
  const { operation, state, attempts } = rows[0]
  await api(review, { operation, state, attempts, action: 'retry' }, null, 409)
  await api(review, { operation, state, attempts, action: 'confirm', messageId: id() })
  await api(review, { operation, state, attempts, action: 'discard' }, null, 409)
  assert.equal((await api(review)).rows.length, 0)
  await call(`${prefix}replies`, 'POST', { ...second, replyId: id() })
  await call(
    `${prefix}links/${source}/${link.workspaceId}/${link.userId}`,
    'DELETE',
    undefined,
    token,
    204
  )
  await flushConnector(service)
  assert.equal(posted.length, before + 2)
  console.log(
    `OK: ${
      source
    } synthetic OAuth / signed ingress / deduplicated offline queue / re-hello / WebSocket wake / poll and ack / reply once / uncertain stop / unlink (platform HTTP simulated)`
  )
}
