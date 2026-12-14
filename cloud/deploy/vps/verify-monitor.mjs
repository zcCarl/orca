import assert from 'node:assert/strict'
import { randomBytes, X509Certificate } from 'node:crypto'
import { readFile, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { monitor } from './monitor.mjs'

export async function verifyMonitor(pg, root, instance, key) {
  const snapshot = join(root, 'physical')
  const original = await readFile(join(snapshot, 'snapshot.enc'))
  const now = Date.now()
  const cert = new X509Certificate(await readFile(join(root, 'api/api.pem')))
  const normal = {
    ready: true,
    draining: false,
    totalConnections: 3,
    preAuthConnections: 1,
    queuedBytes: 0,
    controls: 1,
    splices: 1,
    pendingSplices: 0,
    recentReconnects: 1,
    assignments: { requests: 12, failures: 1, startedAt: now - 5000 }
  }
  const authentication = () => ({
    login: { requests: 5, failures: 1 },
    refresh: { requests: 0, failures: 0 }
  })
  const space = { blocks: 8000000, bavail: 4000000, bsize: 1024 }
  const sql = (db, statement) => {
    assert.match(statement, /^BEGIN READ ONLY;/)
    return pg.psql(['-qAt', '-d', db, '-c', statement]).toString().trim()
  }
  const args = {
    dir: root,
    snapshot,
    instance,
    key: () => key,
    push: true,
    sql,
    now,
    authentication,
    relay: () => normal,
    certificates: () => cert.validTo,
    databaseDisk: () => statfs(pg.data)
  }
  const real = await monitor(args)
  assert.deepEqual(
    real.alerts.filter((code) => code.endsWith('_unavailable')),
    []
  )
  assert.equal(real.metrics.archive.enabled, true)
  assert.equal(real.metrics.backup.missingCompletedSegments, 0)
  assert.match(real.metrics.backup.through, /^[0-9A-F]{24}$/)
  assert.equal(real.metrics.push.pending, 0)
  assert.ok(real.metrics.certificates.remainingSeconds > 0)
  const setup = {
    orca_api: `CREATE TEMP TABLE cn_deliveries (LIKE public.cn_deliveries);
      CREATE TEMP TABLE cn_outbox (LIKE public.cn_outbox);
      CREATE TEMP TABLE cn_calls (LIKE public.cn_calls);
      CREATE TEMP TABLE mail_queue (LIKE public.mail_queue INCLUDING DEFAULTS);`,
    orca_push: `CREATE TEMP TABLE push_delivery_batches (LIKE public.push_delivery_batches);`
  }
  const stale = now - 360000
  const seed = {
    orca_api: `INSERT INTO cn_outbox(operation,iid,host,thread,payload,created,available,state,attempts)
      VALUES('one','i','h','t','NOT_FOR_LOGS',${stale},${stale},'queued',0),
            ('two','i','h','t','NOT_FOR_LOGS',${stale},${stale},'uncertain',1);
      INSERT INTO cn_deliveries(did,host,topic,source,thread,seq,operation,payload,created,expires,state,lease,attempts)
      VALUES('d','h','t','discord','thread',1,'op','NOT_FOR_LOGS',${stale},${now + 300000},'queued',0,0);
      INSERT INTO cn_calls(cid,hook,uid,host,epoch,receipt,received,sample,state)
      VALUES('c','hook','user','h',1,'receipt',${stale},0,'missed');
      INSERT INTO mail_queue(mid,payload,available,expires,attempts) VALUES('m','NOT_FOR_LOGS',${stale},${now + 300000},1);`,
    orca_push: `INSERT INTO push_delivery_batches(batch_id,host_fingerprint,registration_id,kind,payload_json,state,due_at,expires_at,lease_until,attempts,created_at)
      VALUES('b','h','r','alert','NOT_FOR_LOGS','pending',${stale},${now + 300000},0,1,${stale});`
  }
  const fixture = (busy) => (db, statement) => {
    if (!setup[db]) return sql(db, statement)
    assert.match(statement, /^BEGIN READ ONLY;/)
    return pg
      .psql(['-qAt', '-d', db, '-c', setup[db] + (busy ? seed[db] : ''), '-c', statement])
      .toString()
      .trim()
  }
  const healthy = { ...args, disk: () => space, databaseDisk: () => space, sql: fixture(false) }
  const quiet = await monitor(healthy)
  assert.deepEqual(quiet.alerts, [])
  assert.equal(quiet.ok, true)
  assert.equal(quiet.metrics.authentication.refresh.failurePercent, null)
  assert.equal(quiet.metrics.relay.assignments.failurePercent, 8.33)
  const failures = await monitor({
    ...healthy,
    authentication: () => ({
      login: { requests: 10, failures: 2 },
      refresh: { requests: 11, failures: 3 }
    })
  })
  assert.deepEqual(failures.alerts, ['login_failures', 'refresh_failures'])
  const busy = await monitor({
    ...healthy,
    sql: fixture(true),
    databaseDisk: () => ({ ...space, bavail: 512 }),
    relay: () => ({ ...normal, draining: true, secret: 'NOT_FOR_LOGS' }),
    certificates: () => new Date(now + 86400000).toISOString()
  })
  assert.equal(busy.ok, false)
  assert.deepEqual(
    busy.alerts.sort(),
    [
      'certificate_expiring',
      'connector_backlog',
      'connector_review',
      'databaseDisk_low',
      'mail_retries',
      'push_backlog',
      'relay_not_serving',
      'webhook_failures'
    ].sort()
  )
  assert.equal(busy.metrics.connector.inboxAgeSeconds, 360)
  assert.equal(busy.metrics.connector.outboxAgeSeconds, 360)
  assert.equal(busy.metrics.push.oldestSeconds, 360)
  assert.ok(!JSON.stringify(busy).includes('NOT_FOR_LOGS'))
  const aged = await monitor({ ...healthy, now: now + 27 * 3600000, push: false })
  assert.ok(aged.alerts.includes('base_stale') && aged.alerts.includes('wal_sync_stale'))
  assert.equal(aged.metrics.push, undefined)
  const bad = await monitor({
    ...healthy,
    key: () => randomBytes(32),
    relay: () => {
      throw Error('NOT_FOR_LOGS')
    }
  })
  assert.deepEqual(bad.alerts, ['backup_unavailable', 'relay_unavailable'])
  assert.equal(bad.metrics.connector.inbox, 0)
  assert.ok(!JSON.stringify(bad).includes('NOT_FOR_LOGS'))
  assert.ok(original.equals(await readFile(join(snapshot, 'snapshot.enc'))))
  console.log(
    'OK: monitor / read-only PostgreSQL and authenticated snapshot / temporary queue backlog / stale backup / wrong key / redacted independent alarms (Relay simulated)'
  )
}
