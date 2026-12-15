import { createServer } from 'node:https'
import { TLSSocket } from 'node:tls'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RelayConfig } from '../config.js'
import type { createRelayServer } from '../relay-server.js'

type Runtime = Pick<ReturnType<typeof createRelayServer>, 'sessions' | 'runtimeCounts' | 'ready'>
export function operatorListener(directory: string, config: RelayConfig, runtime: Runtime) {
  const read = (name: string) => readFileSync(join(directory, name))
  return createServer(
    {
      ca: read('ca.pem'),
      cert: read('relay.pem'),
      key: read('relay.key'),
      requestCert: true,
      rejectUnauthorized: true,
      requestTimeout: 5000
    },
    async (req, res) => {
      res.setHeader('content-type', 'application/json')
      res.setHeader('cache-control', 'no-store')
      if (
        !(req.socket instanceof TLSSocket) ||
        req.socket.getPeerCertificate().subject.CN !== 'operator'
      ) {
        res.writeHead(403).end('{}')
        return
      }
      const drain = req.method === 'POST' && req.url === '/drain'
      if (!drain && !(req.method === 'GET' && req.url === '/status')) {
        res.writeHead(404).end('{}')
        return
      }
      try {
        if (drain) runtime.sessions.drain(5000)
        const status = {
          ready: await runtime.ready(),
          draining: runtime.sessions.isDraining(),
          capacity: config.cells[0]?.capacityRequests,
          ...runtime.runtimeCounts()
        }
        console.log(
          JSON.stringify({
            event: drain ? 'private_drain' : 'private_status',
            operator: req.socket.getPeerCertificate().fingerprint256,
            at: Date.now()
          })
        )
        res.end(JSON.stringify(status))
      } catch {
        res.writeHead(503).end('{}')
      }
    }
  )
}
