import { TLSSocket } from 'node:tls'
import { createServer } from 'node:https'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { DB } from './core.js'
import { validGrants } from './sessions.js'
import { authenticationSummary } from './auth-observations.js'

export function grantListener(dir: string, db: DB) {
  const read = (name: string) => readFileSync(join(dir, name))
  return createServer(
    {
      ca: read('ca.pem'),
      key: read('api.key'),
      cert: read('api.pem'),
      requestCert: true,
      rejectUnauthorized: true,
      requestTimeout: 5000
    },
    async (req, res) => {
      res.setHeader('content-type', 'application/json')
      res.setHeader('cache-control', 'no-store')
      if (
        req.method === 'GET' &&
        req.url === '/auth-status' &&
        req.socket instanceof TLSSocket &&
        req.socket.getPeerCertificate().subject.CN === 'operator'
      ) {
        res.end(JSON.stringify(authenticationSummary(db)))
        return
      }
      if (
        req.method !== 'POST' ||
        req.url !== '/grants' ||
        !(req.socket instanceof TLSSocket) ||
        req.socket.getPeerCertificate().subject.CN !== 'relay'
      ) {
        res.writeHead(403).end('{}')
        return
      }
      try {
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of req) {
          if ((size += chunk.length) > 16384) {
            res.writeHead(413).end('{}')
            return
          }
          chunks.push(chunk)
        }
        const ids = z
          .array(z.string().regex(/^[\w-]{32}$/))
          .max(256)
          .parse(JSON.parse(Buffer.concat(chunks).toString()))
        res.end(JSON.stringify(await validGrants(db, ids)))
      } catch {
        res.writeHead(503).end('{}')
      }
    }
  )
}
