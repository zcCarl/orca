import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

export async function verifyRelayRenewal({
  longRun,
  control,
  first,
  initialGrant,
  assign,
  refresh,
  send
}) {
  const expires = initialGrant.expiresAt
  const remaining = expires - Date.now()
  assert(Number.isSafeInteger(expires) && remaining > 0 && remaining <= 300_000)
  const controller = new AbortController()
  const disconnected = () => controller.abort()
  let heartbeats = 0
  const heartbeat = (raw) => {
    const frame = JSON.parse(raw.toString())
    if (frame.type === 'ping') {
      send(control, 'pong', { t: frame.t })
      heartbeats++
    }
  }
  const waitUntil = async (time) => {
    while (Date.now() < time)
      await sleep(time - Date.now(), undefined, { signal: controller.signal })
    controller.signal.throwIfAborted()
  }
  control.on('message', heartbeat)
  control.once('close', disconnected)
  first.phone.once('close', disconnected)
  try {
    if (longRun)
      console.log(
        'Relay expiry journey: holding paired sockets until the last minute of the original five-minute grant'
      )
    await waitUntil(longRun ? expires - 60_000 : Date.now() + 1100)
    const renewed = await refresh()
    assert(Math.floor(renewed.expiresAt / 1000) > Math.floor(expires / 1000))
    assert(renewed.relayToken !== initialGrant.relayToken)
    assert(Date.now() < expires)
    send(control, 'auth-refresh', { relayJwt: renewed.relayToken })
    if (!longRun) return
    console.log(
      'Relay expiry journey: refresh sent on original control; waiting for original expiry'
    )
    await waitUntil(expires + 10_000)
    assert(heartbeats > 0)
    await assign(401, initialGrant)
    await assign(200, renewed)
    await first.check()
    controller.signal.throwIfAborted()
    assert(Date.now() < renewed.expiresAt)
    console.log(
      `OK: real Relay expiry / original 401 / renewed 200 / same encrypted socket read fresh content / ${heartbeats} heartbeats`
    )
  } finally {
    control.off('message', heartbeat)
    control.off('close', disconnected)
    first.phone.off('close', disconnected)
  }
}
