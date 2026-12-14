import { WebSocketServer, WebSocket } from 'ws'
import {
  CONNECTOR_WAKE_PATH,
  CONNECTOR_WAKE_CLOSE_CODE as close,
  CONNECTOR_WAKE_KEEPALIVE_ACK_FRAME,
  CONNECTOR_WAKE_KEEPALIVE_FRAME,
  CONNECTOR_WAKE_MAX_INBOUND_FRAME_BYTES,
  connectorWakeFrame
} from '@orca-cloud/connector-contract'
import type { Server } from 'node:http'
import { digest, type Service } from '../core.js'
import { identity, type Principal } from './identity.js'

export function wakeUrl(s: Service) {
  return s.origins.connector!.replace(/^https:/, 'wss:') + CONNECTOR_WAKE_PATH
}
export async function attachWake(server: Server, s: Service) {
  const hub = new WebSocketServer({
    noServer: true,
    maxPayload: CONNECTOR_WAKE_MAX_INBOUND_FRAME_BYTES,
    perMessageDeflate: false
  })
  const sockets = new Map<
    string,
    {
      socket: WebSocket
      hash: string
      owner: Principal
      hostRev: number
      shareRev: number
      last: number
    }
  >()
  async function upgrade(
    req: import('node:http').IncomingMessage,
    stream: import('node:stream').Duplex,
    head: Buffer
  ) {
    const reject = (status: string) =>
      stream.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    if (
      req.url !== CONNECTOR_WAKE_PATH ||
      req.headers.origin ||
      (process.env.NODE_ENV === 'production' &&
        req.headers.host !== new URL(s.origins.connector!).host)
    )
      return reject('404 Not Found')
    if (sockets.size >= 4096) return reject('503 Service Unavailable')
    const token = /^Bearer ([\w-]{32})$/.exec(req.headers.authorization ?? '')?.[1]
    if (!token) return reject('401 Unauthorized')
    const hash = digest(token)
    const owner = await identity(s.db, hash, 'wake').catch(() => null)
    if (!owner) return reject('401 Unauthorized')
    hub.handleUpgrade(req, stream, head, (socket) => {
      const slot = owner.mid ? owner.host : owner.sid
      sockets.get(slot)?.socket.close(close.REPLACED)
      const entry = { socket, owner, hash, hostRev: -1, shareRev: -1, last: Date.now() }
      sockets.set(slot, entry)
      socket.on('error', () => socket.terminate())
      socket.on('close', () => {
        if (sockets.get(slot) === entry) sockets.delete(slot)
      })
      socket.on('message', (data, binary) => {
        if (binary || data.toString() !== CONNECTOR_WAKE_KEEPALIVE_FRAME) return socket.close(1008)
        entry.last = Date.now()
        socket.send(CONNECTOR_WAKE_KEEPALIVE_ACK_FRAME)
      })
    })
  }
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    void upgrade(req, socket, head).catch(() => socket.destroy())
  })
  let reading = false
  const tick = async () => {
    if (reading || !sockets.size) return
    reading = true
    try {
      const entries = Array.from(sockets.values())
      for (let offset = 0; offset < entries.length; offset += 200) {
        const batch = entries.slice(offset, offset + 200)
        const marks = batch.map(() => '?').join(',')
        const now = Date.now()
        const live = await s.db.query(
          `SELECT t.digest FROM cn_tokens t JOIN sessions ss ON ss.sid=t.sid JOIN accounts a ON a.uid=ss.uid JOIN profiles p ON p.pid=ss.pid AND p.uid=a.uid WHERE t.digest IN (${marks}) AND t.purpose='wake' AND t.expires>? AND ss.until_ms>? AND a.disabled=0 AND t.oid=COALESCE(p.oid,'') AND (p.oid IS NULL OR EXISTS(SELECT 1 FROM members m WHERE m.uid=a.uid AND m.oid=p.oid))`,
          [...batch.map((e) => e.hash), now, now]
        )
        const valid = new Set(live.map((v) => v.digest))
        const revs = await s.db.query(
          `SELECT * FROM cn_signals WHERE target IN (${marks},${marks})`,
          batch.flatMap((e) => [e.owner.host, e.owner.account])
        )
        const rev = new Map(revs.map((v) => [v.target, Number(v.rev)]))
        for (const e of batch) {
          if (!valid.has(e.hash)) {
            e.socket.close(close.BAD_TOKEN)
            continue
          }
          if (e.last < now - 90000) {
            e.socket.terminate()
            continue
          }
          if (e.socket.readyState !== WebSocket.OPEN) continue
          const host = rev.get(e.owner.host) ?? 0,
            account = rev.get(e.owner.account) ?? 0
          if (e.owner.mid && e.hostRev !== host) e.socket.send(connectorWakeFrame(undefined))
          if (e.shareRev !== account) e.socket.send(connectorWakeFrame('shares_changed'))
          e.hostRev = host
          e.shareRev = account
        }
      }
    } catch {
      for (const { socket } of sockets.values()) socket.close(1013)
    } finally {
      reading = false
    }
  }
  const timer = setInterval(tick, 800).unref()
  const notify = () => void tick()
  const stop = await s.notifications.listen('private_wake', {
    onNotify: notify,
    onReconnect: notify
  })
  return () => {
    clearInterval(timer)
    void stop()
    for (const { socket } of sockets.values()) socket.terminate()
    hub.close()
  }
}
