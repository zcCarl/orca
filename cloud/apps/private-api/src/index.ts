import { flushConnector } from './connector/replies.js'
import { Server } from 'node:http'
import { attachWake } from './connector/wake.js'
import { collectStorage } from './sharing/storage.js'
import { serve } from '@hono/node-server'
import { privateApi } from './app.js'
import { grantListener } from './grants.js'
import { join } from 'node:path'
import { openService, startDistribution } from './service.js'
import { cleanup } from './schema.js'
import { bootstrap, flushMail } from './web.js'
import { locked } from './core.js'

const dir = process.env.PRIVATE_DIR ?? '/run/private'
if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL)
  throw new Error('database_required')
const s = await openService(dir)
if (process.argv[2] === 'bootstrap') {
  try {
    console.log(await bootstrap(s, process.argv[3] ?? ''))
  } finally {
    await s.db.close()
  }
} else if (process.argv[2] === 'worker') {
  let posting = false
  const posts = setInterval(async () => {
    if (posting || !Object.keys(s.providers).length) return
    posting = true
    try {
      await flushConnector(s)
    } catch {
      console.warn('connector_post_deferred')
    } finally {
      posting = false
    }
  }, 500)
  let mailing = false
  const mail = setInterval(async () => {
    if (mailing || !process.env.SMTP_URL) return
    mailing = true
    try {
      await flushMail(s)
    } catch {
      console.warn('delivery_deferred')
    } finally {
      mailing = false
    }
  }, 3000)
  const garbage = setInterval(
    () => void collectStorage(s).catch(() => console.warn('storage_cleanup_deferred')),
    3600000
  )
  const sweep = setInterval(
    () => void locked(s.db, cleanup).catch(() => console.warn('cleanup_deferred')),
    30000
  )
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => {
      clearInterval(posts)
      clearInterval(mail)
      clearInterval(sweep)
      clearInterval(garbage)
      void s.db.close()
    })
} else {
  void startDistribution(s, process.env.PRIVATE_RELEASES ?? join(dir, 'releases'))
  const grant = grantListener(dir, s.db)
  grant.listen(Number(process.env.GRANTS_PORT ?? 8443))
  const server = serve({ fetch: privateApi(s).fetch, port: Number(process.env.PORT ?? 8080) })
  if (!(server instanceof Server)) throw new Error('private_http_required')
  const stopWake = await attachWake(server, s)
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => {
      stopWake()
      grant.close()
      server.close(() => void s.db.close())
    })
}
