import { request } from 'node:https'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { audit, requireThat, Rejection, type App, type Service } from './core.js'
import { browser } from './web.js'

export function pushControl(dir: string, origin = 'https://push:8443') {
  const read = (name: string) => readFileSync(join(dir, name))
  const tls = { ca: read('ca.pem'), cert: read('api.pem'), key: read('api.key') }
  return (body?: object) =>
    new Promise<object>((resolve, reject) => {
      const fail = () => reject(new Rejection(503, 'push_unavailable'))
      const req = request(
        origin + '/hosts',
        { ...tls, method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(4000) },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume()
            fail()
            return
          }
          let data = ''
          res.on('error', fail)
          res.on('data', (chunk) => {
            data += chunk
            if (data.length > 1048576) res.destroy(new Error('oversize'))
          })
          res.on('end', () => {
            try {
              resolve(JSON.parse(data))
            } catch {
              fail()
            }
          })
        }
      )
      req.on('error', fail)
      req.end(body ? JSON.stringify(body) : undefined)
    })
}
export function pushRoutes(app: App, s: Service) {
  app.on(['GET', 'POST'], '/v1/web/admin/push', async (c) => {
    const admin = await browser(s.db, c, true)
    requireThat(admin.admin, 403, 'admin_required')
    if (!s.pushControl) return c.json({ enabled: false })
    if (c.req.method === 'GET') return c.json({ enabled: true, ...(await s.pushControl()) })
    const body = z
      .object({ host: z.string().regex(/^[\w-]{16}$/), allow: z.boolean() })
      .parse(await c.req.json())
    await audit(
      s.db,
      admin.uid,
      body.allow ? 'push_approval_requested' : 'push_revocation_requested',
      body.host
    )
    await s.pushControl(body)
    await audit(s.db, admin.uid, body.allow ? 'push_approved' : 'push_revoked', body.host)
    return c.json({ ok: true })
  })
}
