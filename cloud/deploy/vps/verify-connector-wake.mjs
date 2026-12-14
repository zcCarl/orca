import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { createRequire } from 'node:module'
import { setImmediate } from 'node:timers/promises'

const { WebSocket, WebSocketServer } = createRequire(
  new URL('../../../package.json', import.meta.url)
)('ws')

export async function verifyConnectorWake(app, signed) {
  app.activateInstance(signed({ revision: 8, expiresAt: Date.now() + 60_000 }))
  const wakeUrl = app.privateOrigins.connector.replace('https:', 'wss:') + '/v1/connector/wake'
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  const events = new EventEmitter()
  const wait = (event, emitter = events) =>
    once(emitter, event, { signal: AbortSignal.timeout(5000) })
  let opens = 0
  let tokens = 0
  let wakes = 0
  const deps = {
    random: () => 0,
    token: async () => {
      tokens++
      return { token: 'synthetic' }
    },
    socketFactory(url) {
      opens++
      assert.equal(url, wakeUrl)
      return new WebSocket(`ws://127.0.0.1:${server.address().port}/v1/connector/wake`)
    },
    events: {
      opened: () => events.emit('opened'),
      wake() {
        wakes++
        events.emit('wake')
      },
      ended: (end) => events.emit('ended', end)
    }
  }
  const channel = new app.ConnectorWakeChannel(deps)
  const pending = Promise.withResolvers()
  const late = new app.ConnectorWakeChannel({ ...deps, token: () => pending.promise })
  try {
    await wait('listening', server)
    for (const url of [
      wakeUrl + '?extra',
      wakeUrl + '/',
      'wss://connector.orca.dev/v1/connector/wake',
      app.pinnedInstance.origins.connector.replace('https:', 'wss:') + '/v1/connector/wake'
    ]) {
      channel.offer({ wakeUrl: url })
      assert.equal(channel.active, false)
    }
    assert.equal(tokens, 0)
    const connection = wait('connection', server)
    const opened = wait('opened')
    channel.offer({ wakeUrl })
    const [peer] = await connection
    await opened
    const wake = wait('wake')
    peer.send(app.CONNECTOR_WAKE_FRAME)
    await wake
    assert.equal(channel.connected, true)
    late.offer({ wakeUrl })
    const closed = wait('close', peer)
    const ended = wait('ended')
    app.restoreInstance(signed({ revision: 9, expiresAt: 1 }))
    assert.throws(
      () => app.openConnectorWakeSocket(wakeUrl, 'synthetic', null, {}, deps.socketFactory),
      /wake_instance_mismatch/
    )
    pending.resolve({ token: 'synthetic-late' })
    peer.send(app.CONNECTOR_WAKE_FRAME)
    const [[end]] = await Promise.all([ended, closed])
    assert.equal(end.action, 'until-hello')
    assert.equal(channel.connected, false)
    channel.offer({ wakeUrl })
    await setImmediate()
    assert.equal(late.active, false)
    assert.equal(channel.active, false)
    assert.deepEqual({ opens, tokens, wakes }, { opens: 1, tokens: 1, wakes: 1 })
    console.log(
      'OK: Connector loopback WebSocket / valid wake / stale and mismatched offers, late dial and expired frame refused'
    )
  } finally {
    channel.stop()
    late.stop()
    for (const socket of server.clients) socket.terminate()
    await new Promise((resolve) => server.close(resolve))
  }
}
