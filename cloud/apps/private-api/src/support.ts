import type { Context } from 'hono'
import { z } from 'zod'
import {
  audit,
  day,
  digest,
  id,
  locked,
  minute,
  one,
  open,
  requireThat,
  seal,
  type App,
  type DB,
  type Service
} from './core.js'
import { browser } from './web.js'

export const supportSchema = [
  `CREATE TABLE IF NOT EXISTS support_cases(cid TEXT PRIMARY KEY,kind TEXT NOT NULL,state TEXT NOT NULL,created BIGINT NOT NULL,expires BIGINT NOT NULL,delete_hash TEXT UNIQUE,submission TEXT UNIQUE,content TEXT NOT NULL,bytes INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS support_expiry ON support_cases(expires)`,
  `CREATE TABLE IF NOT EXISTS diagnostic_permits(token_hash TEXT PRIMARY KEY,submission TEXT NOT NULL,bytes INTEGER NOT NULL,expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS usage_rollups(bucket BIGINT NOT NULL,event TEXT NOT NULL,total BIGINT NOT NULL,expires BIGINT NOT NULL,PRIMARY KEY(bucket,event))`
]
const cap = 4 * 1024 * 1024
const submission = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/)
const meta = z.string().min(1).max(128)
const feedback = z.object({
  feedback: z
    .string()
    .trim()
    .min(1)
    .max(128 * 1024),
  submissionType: z.enum(['feedback', 'crash', 'connection_diagnostics']),
  appVersion: meta,
  platform: meta,
  osRelease: meta,
  arch: meta,
  githubLogin: meta.nullish(),
  githubEmail: z.email().max(254).nullish()
})
const usage = z.strictObject({
  event: z.enum(['app_opened', 'workspace_created', 'agent_started', 'mobile_session_opened'])
})
const masked = '[redacted]'
function redact(value: string) {
  return value
    .replace(/\b(?:https?|wss?):\/\/[^\s<>]+/gi, masked)
    .replace(/\b(?:bearer|basic)\s+\S+/gi, masked)
    .replace(
      /\b(?:password|token|cookie|authorization|secret|api[_-]?key|pairing[_-]?code)\s*[:=]\s*[^\r\n]*/gi,
      masked
    )
    .replace(/(?:[a-z]:[\\/]users|\/users|\/home)[\\/][^\s]+/gi, masked)
    .replace(/\S+@\S+\.\S+/g, masked)
}
function scrub(value: unknown, depth = 0): unknown {
  requireThat(depth < 32, 400, 'invalid_diagnostics')
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1))
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        redact(k),
        /authorization|cookie|token|secret|password|prompt|command|email|url|path|api.?key|pairing|headers|request.body/i.test(
          k
        )
          ? masked
          : scrub(v, depth + 1)
      ])
    )
  return value
}
function diagnostics(data: string, expected: string) {
  const lines = data.trimEnd().split('\n')
  requireThat(lines.length <= 50000 && Buffer.byteLength(data) <= cap, 400, 'invalid_diagnostics')
  return lines
    .map((line, i) => {
      const parsed = JSON.parse(line)
      requireThat(
        parsed && typeof parsed === 'object' && !Array.isArray(parsed),
        400,
        'invalid_diagnostics'
      )
      if (!i)
        requireThat(
          parsed.type === 'bundle-header' &&
            parsed.schema_version === 1 &&
            parsed.bundle_submission_id === expected,
          400,
          'invalid_diagnostics'
        )
      return JSON.stringify(scrub(parsed))
    })
    .join('\n')
}
async function screenshot(file: File) {
  const raw = Buffer.from(await file.arrayBuffer())
  const signature = raw.subarray(0, 12).toString('hex')
  const valid =
    file.type === 'image/png'
      ? signature.startsWith('89504e470d0a1a0a')
      : file.type === 'image/jpeg'
        ? signature.startsWith('ffd8ff')
        : file.type === 'image/gif'
          ? /^47494638(37|39)61/.test(signature)
          : file.type === 'image/webp' && /^52494646.{8}57454250/.test(signature)
  requireThat(valid, 400, 'invalid_image')
  return { type: file.type, data: raw.toString('base64') }
}
async function readFeedback(c: Context) {
  const multipart = c.req.header('content-type')?.startsWith('multipart/form-data;')
  const form = multipart ? await c.req.formData().catch(() => null) : null
  requireThat(!multipart || form, 400, 'invalid_form')
  const input = feedback.parse(form ? Object.fromEntries(form) : await c.req.json())
  const { githubLogin, githubEmail, submissionType: kind, ...report } = input
  const files = form?.getAll('feedbackImage') ?? []
  requireThat(files.length <= 4 && (!files.length || kind === 'feedback'), 400, 'invalid_image')
  const images = []
  let bytes = 0
  for (const file of files) {
    requireThat(file instanceof File && (bytes += file.size) <= cap, 400, 'invalid_image')
    images.push(await screenshot(file))
  }
  const attachment = form?.get('diagnosticBundleFile')
  let bundle: string | undefined
  if (attachment != null) {
    requireThat(
      kind === 'crash' &&
        attachment instanceof File &&
        attachment.size === Number(form?.get('diagnosticBundleBytes')) &&
        attachment.size <= cap,
      400,
      'invalid_diagnostics'
    )
    bundle = diagnostics(
      await attachment.text(),
      submission.parse(form?.get('diagnosticBundleSubmissionId'))
    )
  }
  return {
    kind,
    content: {
      report: scrub(report),
      images,
      bundle,
      contact: kind === 'connection_diagnostics' ? undefined : { githubLogin, githubEmail }
    }
  }
}
async function save(
  tx: DB,
  s: Service,
  kind: string,
  content: unknown,
  requestId?: string,
  remove?: string
) {
  const cid = id(),
    created = Date.now()
  const payload = JSON.stringify(content)
  const fingerprint = requestId ? digest(s.instance + ':' + requestId) : null
  if (
    fingerprint &&
    (await one(tx, 'SELECT cid FROM support_cases WHERE submission=?', fingerprint))
  )
    return
  const { used } = (await one(tx, 'SELECT COALESCE(SUM(bytes),0) AS used FROM support_cases')) ?? {}
  const bytes = Buffer.byteLength(payload)
  requireThat(Number(used) + bytes <= 1024 ** 3, 503, 'support_storage_full')
  await tx.query(
    "INSERT INTO support_cases(cid,kind,state,created,expires,delete_hash,submission,content,bytes) VALUES(?,?,'open',?,?,?,?,?,?)",
    [
      cid,
      kind,
      created,
      created + (kind === 'feedback' ? 30 : 7) * day,
      remove ? digest(remove) : null,
      fingerprint,
      seal(s, `case:${cid}`, payload),
      bytes
    ]
  )
}
async function admin(tx: DB, c: Context) {
  const who = await browser(tx, c, true)
  requireThat(who.admin, 403, 'admin_required')
  return who.uid
}
export function supportRoutes(app: App, s: Service) {
  app.post('/v1/feedback', async (c) => {
    const requestId = submission.optional().parse(c.req.header('idempotency-key'))
    const { kind, content } = await readFeedback(c)
    await locked(s.db, (tx) => save(tx, s, kind, content, requestId))
    return c.json({ ok: true, imagesDelivered: true })
  })
  app.post('/v1/diagnostics/token', async (c) => {
    const { bundle_submission_id, bytes } = z
      .strictObject({
        bundle_submission_id: submission,
        bytes: z.number().int().positive().max(cap)
      })
      .parse(await c.req.json())
    const token = id(),
      expires = Date.now() + 5 * minute
    await s.db.query(
      'INSERT INTO diagnostic_permits(token_hash,submission,bytes,expires) VALUES(?,?,?,?)',
      [digest(token), bundle_submission_id, bytes, expires]
    )
    return c.json({
      token,
      expires_at: new Date(expires).toISOString(),
      upload_url: s.issuer + '/v1/diagnostics/upload',
      max_bytes: cap
    })
  })
  app.post('/v1/diagnostics/upload', async (c) => {
    const token = c.req.header('authorization')?.match(/^Bearer ([\w-]{32})$/)?.[1]
    requireThat(token, 401, 'permit_required')
    const raw = await c.req.text()
    const key = digest(token),
      permit = await one(
        s.db,
        'SELECT submission,bytes FROM diagnostic_permits WHERE token_hash=? AND expires>?',
        key,
        Date.now()
      )
    requireThat(permit, 401, 'permit_required')
    requireThat(Buffer.byteLength(raw) === Number(permit.bytes), 400, 'size_mismatch')
    const bundle = diagnostics(raw, String(permit.submission))
    const ticket = id()
    await locked(s.db, async (tx) => {
      requireThat(
        await one(
          tx,
          'SELECT token_hash FROM diagnostic_permits WHERE token_hash=? AND expires>?',
          key,
          Date.now()
        ),
        401,
        'permit_required'
      )
      await tx.query('DELETE FROM diagnostic_permits WHERE token_hash=?', [key])
      await save(tx, s, 'diagnostics', { bundle }, undefined, ticket)
    })
    return c.json({ ticket_id: ticket })
  })
  app.post('/diagnostics/delete/:ticket', async (c) => {
    await s.db.query('DELETE FROM support_cases WHERE delete_hash=?', [
      digest(submission.parse(c.req.param('ticket')))
    ])
    return c.json({ ok: true })
  })
  app.post('/v1/telemetry', async (c) => {
    requireThat(process.env.PRIVATE_USAGE_ENABLED === 'true', 403, 'collection_disabled')
    const { event } = usage.parse(await c.req.json())
    const bucket = Math.floor(Date.now() / day) * day
    await s.db.query(
      'INSERT INTO usage_rollups(bucket,event,total,expires) VALUES(?,?,1,?) ON CONFLICT(bucket,event) DO UPDATE SET total=usage_rollups.total+1',
      [bucket, event, bucket + 30 * day]
    )
    return c.json({ ok: true })
  })
  app.get('/v1/web/admin/support', async (c) => {
    await admin(s.db, c)
    const offset = z.coerce
      .number()
      .int()
      .nonnegative()
      .max(10000000)
      .parse(c.req.query('offset') ?? 0)
    const cases = await s.db.query(
      'SELECT cid,kind,state,created,expires,bytes FROM support_cases WHERE expires>? ORDER BY created DESC,cid LIMIT 26 OFFSET ?',
      [Date.now(), offset]
    )
    const usage = await s.db.query(
      'SELECT bucket,event,total FROM usage_rollups WHERE expires>? ORDER BY bucket DESC,event',
      [Date.now()]
    )
    return c.json({
      cases: cases.slice(0, 25),
      more: cases.length > 25,
      usage,
      enabled: process.env.PRIVATE_USAGE_ENABLED === 'true'
    })
  })
  app.post('/v1/web/admin/support', async (c) => {
    const { cid, action } = z
      .strictObject({
        cid: submission,
        action: z.enum(['view', 'open', 'processing', 'resolved', 'delete'])
      })
      .parse(await c.req.json())
    return locked(s.db, async (tx) => {
      const actor = await admin(tx, c)
      const row = await one(
        tx,
        'SELECT content FROM support_cases WHERE cid=? AND expires>?',
        cid,
        Date.now()
      )
      requireThat(row, 404, 'case_unavailable')
      await audit(tx, actor, 'support_' + action, cid)
      if (action === 'view')
        return c.json({ content: JSON.parse(open(s, `case:${cid}`, row.content)) })
      if (action === 'delete') await tx.query('DELETE FROM support_cases WHERE cid=?', [cid])
      else await tx.query('UPDATE support_cases SET state=? WHERE cid=?', [action, cid])
      return c.json({ ok: true })
    })
  })
}
