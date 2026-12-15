import { z } from 'zod'
import { audit, day, locked, one, requireThat, text, type App, type Service } from '../core.js'
import { browser } from '../web.js'

const pending = `SELECT o.operation,o.created,o.state,o.attempts,i.source,i.name,l.oid FROM cn_outbox o JOIN cn_installs i ON i.iid=o.iid JOIN cn_links l ON l.lid=i.lid WHERE o.state IN ('failed','uncertain')`
export function reconciliationRoutes(app: App, s: Service) {
  const path = '/v1/web/admin/deliveries'
  app.get(path, async (c) => {
    requireThat((await browser(s.db, c, true)).admin, 403, 'admin_required')
    const rows = await s.db.query(`${pending} ORDER BY o.created,o.operation LIMIT 100`)
    return c.json({
      rows: rows.map((row) => ({
        ...row,
        canRetry:
          row.state === 'failed' &&
          Number(row.created) > Date.now() - day &&
          Number(row.attempts) < 8
      }))
    })
  })
  app.post(path, async (c) => {
    const req = z
      .strictObject({
        operation: text,
        state: z.enum(['uncertain', 'failed']),
        action: z.enum(['confirm', 'discard', 'retry']),
        attempts: z.number().int().nonnegative(),
        messageId: text.optional()
      })
      .parse(await c.req.json())
    return locked(s.db, async (tx) => {
      const admin = await browser(tx, c, true)
      requireThat(admin.admin, 403, 'admin_required')
      const item = await one(tx, `${pending} AND o.operation=?`, req.operation)
      requireThat(
        item && item.state === req.state && Number(item.attempts) === req.attempts,
        409,
        'stale_review'
      )
      const retry = req.action === 'retry'
      if (retry)
        requireThat(
          item.state === 'failed' && Number(item.created) > Date.now() - day && req.attempts < 8,
          409,
          'retry_not_allowed'
        )
      if (req.action === 'confirm')
        requireThat(item.state === 'uncertain' && req.messageId, 400, 'message_id_required')
      const state = retry ? 'queued' : req.action === 'confirm' ? 'posted' : 'cancelled'
      await tx.query(
        "UPDATE cn_outbox SET state=?,available=?,lease=NULL,message=?,payload=CASE WHEN ?='queued' THEN payload ELSE '' END WHERE operation=?",
        [state, Date.now(), state === 'posted' ? req.messageId : null, state, item.operation]
      )
      await audit(tx, admin.uid, 'connector_review_' + req.action, item.operation)
      return c.json({ ok: true })
    })
  })
}
