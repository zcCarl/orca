import { createServer } from 'node:https'
import { TLSSocket } from 'node:tls'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { CloudDatabase as DB } from '@orca-cloud/cloud-database/cloud-database'

const decision = z.object({ host: z.string().regex(/^[\w-]{16}$/), allow: z.boolean() })
export async function pushAccess<T>(
  db: DB,
  host: string,
  op: (tx: DB) => Promise<T>,
  register = false
) {
  return db.transaction(async (tx) => {
    await tx.lockQuotaScope('private-push:' + host)
    const [row] = await tx.query('SELECT state FROM private_push_hosts WHERE host=?', [host])
    if (!row && register) {
      await tx.lockQuotaScope('private-push:pending')
      await tx.query("DELETE FROM private_push_hosts WHERE state='pending' AND updated<?", [
        Date.now() - 86400000
      ])
      const [count] = await tx.query(
        "SELECT COUNT(*) AS n FROM private_push_hosts WHERE state='pending'"
      )
      if (Number(count?.n) < 512)
        await tx.query("INSERT INTO private_push_hosts(host,state,updated) VALUES(?,'pending',?)", [
          host,
          Date.now()
        ])
    }
    return row?.state === 'approved' ? op(tx) : null
  })
}
export async function decidePush(db: DB, body: unknown) {
  const { host, allow } = decision.parse(body)
  return db.transaction(async (tx) => {
    await tx.lockQuotaScope('private-push:' + host)
    const [existing] = await tx.query('SELECT state FROM private_push_hosts WHERE host=?', [host])
    if (!existing) return false
    await tx.query('UPDATE private_push_hosts SET state=?,updated=? WHERE host=?', [
      allow ? 'approved' : 'revoked',
      Date.now(),
      host
    ])
    if (!allow) {
      for (const table of [
        'push_sessions',
        'push_challenges',
        'push_devices',
        'push_delivery_batches'
      ])
        await tx.query(`DELETE FROM ${table} WHERE host_fingerprint=?`, [host])
    }
    return true
  })
}
export function pushAdmin(dir: string, db: DB) {
  const read = (name: string) => readFileSync(join(dir, name))
  return createServer(
    {
      ca: read('ca.pem'),
      cert: read('push.pem'),
      key: read('push.key'),
      requestCert: true,
      rejectUnauthorized: true,
      requestTimeout: 5000
    },
    async (req, res) => {
      res.setHeader('content-type', 'application/json')
      if (
        !(req.socket instanceof TLSSocket) ||
        req.socket.getPeerCertificate().subject.CN !== 'api' ||
        req.url !== '/hosts'
      ) {
        res.writeHead(403).end('{}')
        return
      }
      try {
        if (req.method === 'GET') {
          const hosts = await db.query(
            `SELECT h.host,h.state,h.updated,COUNT(d.registration_id) AS devices FROM private_push_hosts h LEFT JOIN push_devices d ON d.host_fingerprint=h.host GROUP BY h.host,h.state,h.updated ORDER BY h.updated DESC`
          )
          res.end(JSON.stringify({ hosts }))
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405).end('{}')
          return
        }
        let input = ''
        for await (const chunk of req) {
          input += chunk
          if (input.length > 512) {
            res.writeHead(413).end('{}')
            return
          }
        }
        if (!(await decidePush(db, JSON.parse(input)))) {
          res.writeHead(404).end('{}')
          return
        }
        res.end('{"ok":true}')
      } catch {
        res.writeHead(503).end('{}')
      }
    }
  )
}
