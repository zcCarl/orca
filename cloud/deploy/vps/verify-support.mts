import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { collectBundle } from '../../../src/main/observability/bundle.ts'
import {
  deleteBundle,
  uploadBundle
} from '../../../src/main/observability/diagnostic-bundle-upload.ts'
import { cleanup } from '../../apps/private-api/dist/schema.js'

export async function verifySupport({ service, base, api, dir }) {
  const db = service.db
  const report = {
    feedback: 'sample https://private.test/query?secret=hidden\nAuthorization: sensitive',
    submissionType: 'feedback',
    appVersion: '1',
    platform: 'linux',
    osRelease: '1',
    arch: 'x64'
  }
  const form = new FormData()
  for (const [name, value] of Object.entries(report)) form.set(name, value)
  form.append(
    'feedbackImage',
    new Blob(
      [
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
          'base64'
        )
      ],
      { type: 'image/png' }
    ),
    'synthetic.png'
  )
  const headers = { 'idempotency-key': randomUUID() }
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await fetch(base + '/v1/feedback', { method: 'POST', headers, body: form })).status,
      200
    )
  const path = '/v1/web/admin/support'
  const index = await api(path)
  assert.equal(index.cases.length, 1)
  const cid = index.cases[0].cid
  const { content } = await api(path, { cid, action: 'view' })
  assert.equal(content.images.length, 1)
  assert.equal(content.report.feedback.replaceAll('\r\n', '\n'), 'sample [redacted]\n[redacted]')
  assert.doesNotMatch(
    (await db.query('SELECT content FROM support_cases'))[0].content,
    /sample|sensitive/
  )
  await api(path, { cid, action: 'processing' })
  assert.equal((await api(path)).cases[0].state, 'processing')
  await api(path, { cid, action: 'delete' })
  await api(path, { cid, action: 'view' }, null, 404)
  await api('/v1/feedback', { ...report, submissionType: 'connection_diagnostics' })
  const tokenEndpoint = base + '/v1/diagnostics/token'
  const { payload, bundleSubmissionId } = collectBundle({
    appVersion: '1',
    osRelease: '1',
    platform: 'linux',
    arch: 'x64',
    orcaChannel: 'dev',
    traceFilePath: dir + '/synthetic.log',
    maxFiles: 1
  })
  const original = service.issuer
  service.issuer = base
  try {
    const { ticketId } = await uploadBundle({ payload, bundleSubmissionId, tokenEndpoint })
    const [row] = await db.query("SELECT cid FROM support_cases WHERE kind='diagnostics'")
    assert.notEqual(row.cid, ticketId)
    await deleteBundle({ ticketId, tokenEndpoint })
    assert.equal(
      (await db.query("SELECT cid FROM support_cases WHERE kind='diagnostics'")).length,
      0
    )
  } finally {
    service.issuer = original
  }
  const permit = await api('/v1/diagnostics/token', {
    bundle_submission_id: bundleSubmissionId,
    bytes: Buffer.byteLength(payload)
  })
  const send = () =>
    fetch(base + '/v1/diagnostics/upload', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + permit.token, 'content-type': 'application/x-ndjson' },
      body: payload
    })
  assert.deepEqual((await Promise.all([send(), send()])).map((r) => r.status).sort(), [200, 401])
  const crash = new FormData()
  for (const [k, v] of Object.entries({
    ...report,
    submissionType: 'crash',
    diagnosticBundleSubmissionId: bundleSubmissionId,
    diagnosticBundleBytes: String(Buffer.byteLength(payload))
  }))
    crash.set(k, v)
  crash.append(
    'diagnosticBundleFile',
    new Blob([payload], { type: 'application/x-ndjson' }),
    'synthetic.ndjson'
  )
  assert.equal((await fetch(base + '/v1/feedback', { method: 'POST', body: crash })).status, 200)
  assert.equal((await api(path)).cases.length, 3)
  const before = process.env.PRIVATE_USAGE_ENABLED
  try {
    process.env.PRIVATE_USAGE_ENABLED = 'false'
    await api('/v1/telemetry', { event: 'app_opened' }, null, 403)
    process.env.PRIVATE_USAGE_ENABLED = 'true'
    await api('/v1/telemetry', { event: 'app_opened', user: 'sample' }, null, 400)
    for (let i = 0; i < 2; i++) await api('/v1/telemetry', { event: 'app_opened' })
    assert.equal(Number((await api(path)).usage[0].total), 2)
  } finally {
    if (before === undefined) delete process.env.PRIVATE_USAGE_ENABLED
    else process.env.PRIVATE_USAGE_ENABLED = before
  }
  await db.query('UPDATE support_cases SET expires=0')
  await db.query('UPDATE usage_rollups SET expires=0')
  await cleanup(db)
  assert.equal((await db.query('SELECT cid FROM support_cases')).length, 0)
  assert.equal((await db.query('SELECT event FROM usage_rollups')).length, 0)
  console.log(
    'OK: feedback multipart and JSON / redaction / idempotent retry / crash / desktop diagnostic client / single-use permit / deletion / opt-in aggregate / expiry'
  )
}
