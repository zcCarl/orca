import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { request } from 'node:https'
import { isIP } from 'node:net'
import type { IncomingMessage } from 'node:http'
import type { HostSessionRegistry } from '../connections/host-session-registry.js'
import type { RelayTokenClaims } from './relay-token-verifier.js'

export function vpsSource(request: IncomingMessage): string {
  const address = request.headers['x-private-source']
  return typeof address === 'string' && isIP(address) ? address : 'unknown'
}

// The registry keeps splices alive through a lost control socket. Drain the session, not just the socket.
export function createVpsGrants(directory: string, endpoint: string) {
  const url = new URL(endpoint)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/grants' ||
    url.search ||
    url.hash
  )
    throw new Error('invalid_grants_endpoint')
  const read = (name: string) => readFileSync(join(directory, name))
  const tls = { ca: read('ca.pem'), key: read('relay.key'), cert: read('relay.pem') }
  const tracked = new Map<
    string,
    { userId: string; relayHostId: string; until: number; verified: number }
  >()
  function check(ids: string[]) {
    return new Promise<Set<string>>((resolve, reject) => {
      const req = request(
        url,
        {
          ...tls,
          method: 'POST',
          signal: AbortSignal.timeout(2500),
          headers: { 'content-type': 'application/json' }
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume()
            reject(new Error('grant_service_unavailable'))
            return
          }
          let body = ''
          res.on('data', (chunk) => {
            body += chunk
            if (body.length > 16384) res.destroy(new Error('invalid_grant_response'))
          })
          res.on('error', reject)
          res.on('end', () => {
            try {
              const list: unknown = JSON.parse(body)
              if (!Array.isArray(list) || !list.every((i) => typeof i === 'string'))
                throw new Error('invalid_grant_response')
              resolve(new Set<string>(list))
            } catch (error) {
              reject(error)
            }
          })
        }
      )
      req.on('error', reject)
      req.end(JSON.stringify(ids))
    })
  }
  let running = false
  async function sweep(registry: HostSessionRegistry) {
    if (running) return
    running = true
    try {
      const active = []
      for (const [key, host] of tracked) {
        const session = registry.get(host)
        if (!session || session.state === 'closed') {
          if (host.until < Date.now()) tracked.delete(key)
        } else if (session.identity.jti) active.push({ host, grant: session.identity.jti })
      }
      for (let start = 0; start < active.length; start += 256) {
        const batch = active.slice(start, start + 256)
        let valid: Set<string> | null = null
        try {
          valid = await check(batch.map((entry) => entry.grant))
        } catch {
          console.warn('[relay] grant check unavailable')
        }
        for (const { host, grant } of batch) {
          const current = registry.get(host)
          if (!current || current.identity.jti !== grant || current.regionalDrainAttemptId) continue
          if (valid?.has(grant)) {
            host.verified = Date.now()
            continue
          }
          if (!valid && Date.now() - host.verified < 15000) continue
          await registry.drainHost({
            userId: host.userId,
            relayHostId: host.relayHostId,
            sourceAssignmentEpoch: current.assignmentEpoch,
            graceMs: 0,
            attemptId: `revoked-${grant}`
          })
        }
      }
    } finally {
      running = false
    }
  }
  return {
    async allowed(grant?: string) {
      return !!grant && (await check([grant])).has(grant)
    },
    track(identity: RelayTokenClaims) {
      tracked.set(`${identity.sub}:${identity.relayHostId}`, {
        userId: identity.sub,
        relayHostId: identity.relayHostId,
        until: identity.exp * 1000,
        verified: Date.now()
      })
    },
    watch(registry: HostSessionRegistry) {
      const timer = setInterval(
        () => void sweep(registry).catch(() => console.warn('[relay] grant check unavailable')),
        5000
      )
      timer.unref()
      return () => clearInterval(timer)
    }
  }
}
