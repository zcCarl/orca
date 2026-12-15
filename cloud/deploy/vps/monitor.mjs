import { statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { physicalHealth, walPositionSQL } from './physical.mjs'

const apiSql = `SELECT json_build_object(
  'inbox', (SELECT count(*) FROM cn_deliveries WHERE state IN ('queued','received')),
  'inboxSince', (SELECT min(created) FROM cn_deliveries WHERE state IN ('queued','received')),
  'outbox', (SELECT count(*) FROM cn_outbox WHERE state IN ('queued','sending')),
  'outboxSince', (SELECT min(created) FROM cn_outbox WHERE state IN ('queued','sending')),
  'failed', (SELECT count(*) FROM cn_outbox WHERE state='failed'),
  'uncertain', (SELECT count(*) FROM cn_outbox WHERE state='uncertain'),
  'webhookFailures24h', (SELECT count(*) FROM cn_calls WHERE state IN ('missed','refused')
      AND received >= extract(epoch FROM now() - interval '24 hours') * 1000),
  'mailRetries', (SELECT count(*) FROM mail_queue WHERE attempts > 0))`
const pushSql = `SELECT json_build_object('pending',count(*),'pendingSince',min(created_at))
  FROM push_delivery_batches WHERE state='pending'`
const archiveSql = `SELECT json_build_object('enabled',current_setting('archive_mode') <> 'off',
  'failed',last_failed_time IS NOT NULL AND (last_archived_time IS NULL OR last_failed_time > last_archived_time),
  'lastSuccess',floor(extract(epoch FROM last_archived_time)*1000),
  'pendingFiles',(SELECT count(*) FROM pg_ls_dir('pg_wal/archive_status') f WHERE f LIKE '%.ready'))
  FROM pg_stat_archiver`

function integer(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid observation')
  return value
}
function flag(value) {
  if (typeof value !== 'boolean') throw new Error('Invalid flag')
  return value
}
function diskStats(info) {
  const bytes = Number(info.bavail) * Number(info.bsize)
  const percent = Math.floor((100 * Number(info.bavail)) / Number(info.blocks))
  return { freeMiB: integer(Math.floor(bytes / 1048576)), freePercent: integer(percent) }
}

function failureRate(row) {
  const requests = integer(row.requests)
  const failures = integer(row.failures)
  if (failures > requests) throw new Error('Invalid counters')
  return {
    requests,
    failures,
    failurePercent: requests ? Math.round((10000 * failures) / requests) / 100 : null
  }
}

export async function monitor({
  dir,
  instance,
  snapshot,
  key,
  sql,
  push,
  relay,
  authentication,
  certificates,
  disk = statfs,
  databaseDisk,
  now = Date.now()
}) {
  const alerts = []
  const metrics = {}
  const age = (stamp) => integer(Math.floor((now - integer(stamp)) / 1000))
  const queueAge = (count, since) => (count === 0 && since === null ? 0 : age(since))
  async function observe(name, collect, evaluate) {
    try {
      const data = await collect()
      metrics[name] = data
      evaluate(data)
    } catch {
      alerts.push(name + '_unavailable')
    }
  }
  const query = async (db, statement) =>
    sql(db, `BEGIN READ ONLY; SET LOCAL statement_timeout='5s'; ${statement}; COMMIT;`)
  const lowSpace = (name) => (data) => {
    if (data.freeMiB < 1024 || data.freePercent < 10) alerts.push(name + '_low')
  }
  await observe(
    'objectsDisk',
    async () => diskStats(await disk(join(dir, 'objects'))),
    lowSpace('objectsDisk')
  )
  await observe('backupDisk', async () => diskStats(await disk(snapshot)), lowSpace('backupDisk'))
  await observe(
    'databaseDisk',
    async () => diskStats(await databaseDisk()),
    lowSpace('databaseDisk')
  )
  await observe(
    'certificates',
    async () => {
      const expiry = Date.parse(await certificates())
      return { remainingSeconds: integer(Math.floor((expiry - now) / 1000)) }
    },
    (data) => {
      if (data.remainingSeconds < 30 * 86400) alerts.push('certificate_expiring')
    }
  )
  await observe(
    'backup',
    async () =>
      physicalHealth(snapshot, key(), instance, await query('postgres', walPositionSQL), now),
    (data) => {
      if (data.baseAgeSeconds > 26 * 3600) alerts.push('base_stale')
      if (data.syncAgeSeconds > 600) alerts.push('wal_sync_stale')
      if (data.missingCompletedSegments > 1) alerts.push('wal_behind')
    }
  )
  await observe(
    'archive',
    async () => {
      const row = JSON.parse(await query('postgres', archiveSql))
      return {
        enabled: flag(row.enabled),
        failed: flag(row.failed),
        pendingFiles: integer(row.pendingFiles),
        lastSuccessAgeSeconds: row.lastSuccess === null ? null : age(row.lastSuccess)
      }
    },
    (data) => {
      if (!data.enabled || data.failed) alerts.push('archive_failed')
      if (
        data.pendingFiles &&
        (data.lastSuccessAgeSeconds === null || data.lastSuccessAgeSeconds > 600)
      )
        alerts.push('archive_stalled')
    }
  )
  await observe(
    'connector',
    async () => {
      const row = JSON.parse(await query('orca_api', apiSql))
      return {
        inbox: integer(row.inbox),
        inboxAgeSeconds: queueAge(row.inbox, row.inboxSince),
        outbox: integer(row.outbox),
        outboxAgeSeconds: queueAge(row.outbox, row.outboxSince),
        failed: integer(row.failed),
        uncertain: integer(row.uncertain),
        webhookFailures24h: integer(row.webhookFailures24h),
        mailRetries: integer(row.mailRetries)
      }
    },
    (data) => {
      if (data.inboxAgeSeconds > 300 || data.outboxAgeSeconds > 300)
        alerts.push('connector_backlog')
      if (data.failed || data.uncertain) alerts.push('connector_review')
      if (data.webhookFailures24h) alerts.push('webhook_failures')
      if (data.mailRetries) alerts.push('mail_retries')
    }
  )
  if (push)
    await observe(
      'push',
      async () => {
        const row = JSON.parse(await query('orca_push', pushSql))
        return {
          pending: integer(row.pending),
          oldestSeconds: queueAge(row.pending, row.pendingSince)
        }
      },
      (data) => {
        if (data.oldestSeconds > 60) alerts.push('push_backlog')
      }
    )
  await observe(
    'authentication',
    async () => {
      const row = await authentication()
      return { login: failureRate(row.login), refresh: failureRate(row.refresh) }
    },
    (data) => {
      for (const kind of ['login', 'refresh']) {
        if (data[kind].requests >= 10 && data[kind].failures * 5 >= data[kind].requests)
          alerts.push(kind + '_failures')
      }
    }
  )
  await observe(
    'relay',
    async () => {
      const row = await relay()
      return {
        ready: flag(row.ready),
        draining: flag(row.draining),
        totalConnections: integer(row.totalConnections),
        preAuthConnections: integer(row.preAuthConnections),
        queuedBytes: integer(row.queuedBytes),
        controls: integer(row.controls),
        splices: integer(row.splices),
        pendingSplices: integer(row.pendingSplices),
        recentReconnects: integer(row.recentReconnects),
        assignments: failureRate(row.assignments),
        startedAt: integer(row.assignments.startedAt)
      }
    },
    (data) => {
      if (!data.ready || data.draining) alerts.push('relay_not_serving')
    }
  )
  return { ok: alerts.length === 0, checkedAt: new Date(now).toISOString(), metrics, alerts }
}
