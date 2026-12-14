import { verifyPlatforms } from './verify-platforms.mts'
import assert from 'node:assert/strict'
import { randomBytes, createHmac } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { WebSocket } from 'ws'
import {
  loadOrCreateConnectorHostKey,
  signConnectorHostProof
} from '../../../src/main/connector-cloud/connector-host-key.ts'
import { hashRelayCredential } from '../../../src/shared/remote-runtime/relay/relay-credential-hash.ts'
import {
  ConnectorHelloResponseSchema,
  ConnectorPollResponseSchema,
  ConnectorSharesMineSchema,
  WebhookViewSchema,
  WebhookEnvelopeSchema,
  webhookRuleId
} from '../../packages/connector-contract/dist/index.js'
import { id } from '../../apps/private-api/dist/core.js'

export async function verifyConnector({ service, base, dir, first, peer, api, orgId, otherOrg }) {
  const prefix = '/v1/connector/',
    mint = '/v1/desktop/auth/connector-token'
  async function issue(session) {
    const machineId = id(),
      home = join(dir, machineId)
    mkdirSync(home)
    const key = await loadOrCreateConnectorHostKey(home)
    const signed = () => ({
      machineId,
      hostKey: signConnectorHostProof(key, {
        userId: session.cloud.userId,
        machineId,
        signedAt: Date.now(),
        reset: false
      })
    })
    const body = signed(),
      grant = await api(mint, body, session.accessToken)
    assert.equal((await api(mint, body, session.accessToken, 403)).error, 'host_proof_replayed')
    return { grant, signed }
  }
  const { grant, signed } = await issue(first),
    guest = await issue(peer)
  let token = grant.connectorToken
  const share = id(),
    botId = id(),
    root = '/v1/shares/' + share,
    offerPath = `${prefix}bots/${botId}/shares/${share}`
  const publicKey = () => randomBytes(32).toString('base64')
  const hello = {
    v: 1,
    contract: 1,
    hostName: 'Local',
    platform: 'linux',
    runtime: 'desktop',
    orcaVersion: 'private',
    features: ['bots.shares', 'webhook', 'trigger', 'connector-wake-v1'],
    promptKinds: [],
    sources: [],
    hostKey: publicKey(),
    bots: [
      {
        id: botId,
        name: 'Example',
        agent: 'agent',
        members: [],
        paused: false,
        sharedWith: [{ shareId: share, email: peer.cloud.email }]
      }
    ],
    triggers: [],
    triggersTruncated: false
  }
  async function call(path, method = 'GET', body, auth = token, expected = 200, headers = {}) {
    const response = await fetch(base + path, {
      method,
      redirect: 'error',
      headers: { authorization: 'Bearer ' + auth, 'content-type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(7000)
    })
    const answer = await response.json().catch(() => null)
    if (response.status !== expected)
      throw new Error(
        `Connector ${method} ${path.split('/')[2]}: ${response.status} ${answer?.error ?? ''} expected ${expected}`
      )
    return answer
  }
  await call(prefix + 'hello', 'PUT', hello, grant.wakeToken.token, 401)
  const say = async () =>
    ConnectorHelloResponseSchema.parse(await call(prefix + 'hello', 'PUT', hello))
  let { helloRev, wake } = await say()
  assert(wake?.wakeUrl === 'wss://connect.p0.test/v1/connector/wake')
  const poll = async () =>
    ConnectorPollResponseSchema.parse(
      await call(prefix + 'poll', 'POST', { v: 1, helloRev, holdMs: 0 })
    )
  async function take(kind, received = false) {
    const batch = await poll(),
      entry = batch.deliveries[0]
    assert.equal(entry?.kind, kind)
    const ack = {
      deliveryId: entry.deliveryId,
      ...(received ? { step: 'received' } : { step: 'done', result: { outcome: 'accepted' } })
    }
    await call(prefix + 'acks', 'POST', { v: 1, helloRev, acks: [ack] }, token, 204)
    return entry
  }
  const socket = new WebSocket(base.replace('http:', 'ws:') + prefix + 'wake', {
    headers: { Authorization: `Bearer ${grant.wakeToken.token}` }
  })
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
    const read = async (type) => {
      for (;;) {
        const [frame] = await once(socket, 'message', { signal: AbortSignal.timeout(4000) })
        if (JSON.parse(frame.toString()).type === type) return
      }
    }
    const alive = read('keepalive-ack')
    socket.send('{"type":"keepalive"}')
    await alive
    const mine = async (auth = peer.accessToken) =>
      ConnectorSharesMineSchema.parse(await call('/v1/shares/mine', 'GET', undefined, auth))
    assert.equal((await mine()).shares[0]?.state, 'needs-accept')
    assert.equal((await mine(first.accessToken)).shares.length, 0)
    const accept = { v: 1, devicePublicKey: publicKey(), sealKey: publicKey() }
    await take('share_resolved')
    const awake = read('wake')
    await call(root + '/accept', 'POST', accept, guest.grant.connectorToken, 202)
    await awake
    await take('share_accept')
    await call(
      offerPath + '/offer',
      'PUT',
      { v: 1, devicePublicKey: accept.devicePublicKey, sealedOffer: 'opaque' },
      token,
      204
    )
    assert.equal((await mine()).shares[0]?.state, 'ready')
    const device = offerPath + '/devices/' + id(),
      phone = randomBytes(32).toString('base64url')
    await call(device, 'PUT', { v: 1, credentialHash: hashRelayCredential(phone) }, token, 204)
    const hold = { v: 1, clientMessageId: id(), sealed: 'synthetic-ciphertext' }
    for (const status of ['held', 'duplicate'])
      assert.equal((await call(root + '/messages', 'POST', hold, phone)).status, status)
    const received = await take('share_send', true)
    helloRev = (await say()).helloRev
    assert.equal((await poll()).unsettled?.[0].deliveryId, received.deliveryId)
    await call(
      prefix + 'acks',
      'POST',
      {
        v: 1,
        helloRev,
        acks: [{ step: 'done', deliveryId: received.deliveryId, result: { outcome: 'accepted' } }]
      },
      token,
      204
    )
    assert.equal(
      (await call(root + '/messages', 'GET', undefined, phone)).held[0].state,
      'delivered'
    )
    await call(device, 'DELETE', undefined, token, 204)
    await call(root + '/messages', 'GET', undefined, phone, 401)
    await api('/v1/desktop/auth/org', { orgId: otherOrg }, peer.accessToken)
    assert.equal((await mine()).shares.length, 0)
    await call('/v1/shares/mine', 'GET', undefined, guest.grant.connectorToken, 401)
    await api('/v1/desktop/auth/org', { orgId }, peer.accessToken)
    const renewed = await api(mint, guest.signed(), peer.accessToken)
    await call(root + '/decline', 'POST', { v: 1 }, renewed.connectorToken)
    await take('share_declined')
    assert.equal((await mine()).shares.length, 0)
    console.log(
      'OK: desktop host proof / scoped wake WS / invite / accepted offer / mobile hold / unsettled receipt / org isolation / decline'
    )
    const hooks = prefix + 'webhooks',
      mintHook = { v: 1, operationId: id(), automationId: id(), botId }
    const hook = WebhookViewSchema.parse(await call(hooks, 'POST', mintHook))
    const path = hooks + '/' + hook.hookId,
      url = new URL(hook.url).pathname
    assert.equal((await call(hooks, 'POST', mintHook)).hookId, hook.hookId)
    hello.triggers.push({
      source: 'webhook',
      event: 'call',
      botId,
      automationId: mintHook.automationId,
      rev: 1,
      id: webhookRuleId(hook.hookId),
      textContains: 'success',
      graceMinutes: 3
    })
    helloRev = (await say()).helloRev
    const { key } = await call(path + '/reveal', 'POST', { v: 1 })
    const secret = id()
    await call(
      path + '/secret',
      'PUT',
      { v: 1, operationId: id(), adapter: 'github', secret },
      token,
      200
    )
    const post = (payload, delivery, expected = 200, auth = key) =>
      call(url, 'POST', payload, auth, expected, {
        'x-github-delivery': delivery,
        'x-hub-signature-256':
          'sha256=' + createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex')
      })
    const revoked = once(socket, 'close', { signal: AbortSignal.timeout(6000) })
    await api('/v1/desktop/auth/org', { orgId: otherOrg }, first.accessToken)
    assert.equal((await revoked)[0], 4401)
    console.log('OK: switching organizations closed the active Connector Wake socket')
    await post({ name: 'success' }, id(), 404)
    await call(hooks, 'GET', undefined, token, 401)
    await api('/v1/desktop/auth/org', { orgId }, first.accessToken)
    const current = await api(mint, signed(), first.accessToken)
    token = current.connectorToken
    helloRev = (await say()).helloRev
    assert.equal((await call(hooks)).hooks[0].hookId, hook.hookId)
    assert.equal((await post({ name: 'skipped' }, id())).status, 'ignored')
    const event = id(),
      body = { name: 'success', value: key }
    const results = await Promise.all([post(body, event), post(body, event)])
    assert.deepEqual(results.map((r) => r.status).sort(), ['duplicate', 'queued'])
    const item = await take('trigger'),
      cid = item.event.key,
      details = prefix + 'webhook-calls/' + cid
    const envelope = WebhookEnvelopeSchema.parse(await call(details + '/envelope'))
    assert(!JSON.stringify(envelope).includes(key))
    assert(!envelope.headers.authorization)
    const runId = id(),
      start = (r, expect = 200) =>
        call(details + '/start', 'POST', { v: 1, runId: r }, token, expect)
    assert.equal((await start(runId)).started, true)
    assert.equal((await start(runId)).runId, runId)
    assert.equal((await start(id(), 409)).error, 'started_for_another_run')
    await call(path + '/sample', 'POST', { v: 1, operationId: id() })
    assert.equal(
      (await call(path + '/rotate', 'POST', { v: 1, operationId: id(), stopNow: true }))
        .cancelledCalls,
      1
    )
    await post(body, id(), 404)
    assert.equal((await poll()).deliveries.length, 0)
    await call(path, 'DELETE', undefined, token, 204)
    console.log(
      'OK: webhook filters / signed callback / atomic dedup / envelope / run ownership / rotation / cancelled pending delivery'
    )
    await verifyPlatforms({
      api,
      service,
      base,
      orgId,
      token,
      wakeToken: current.wakeToken.token,
      call,
      hello,
      botId,
      say: async () => {
        helloRev = (await say()).helloRev
      },
      poll,
      take,
      revision: () => helloRev
    })
  } finally {
    socket.terminate()
  }
}
