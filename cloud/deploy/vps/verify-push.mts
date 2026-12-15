import { generateKeyPairSync, randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { answerPushHostChallenge } from '../../../src/main/runtime/push/push-host-proof.ts'
import { openPushDatabase } from '../../apps/push/dist/database/push-database.js'
import { createPushServer } from '../../apps/push/dist/push-server.js'
import { pushAdmin } from '../../apps/push/dist/host-auth/private-hosts.js'
import { pushControl } from '../../apps/private-api/dist/push.js'
import { id, digest } from '../../apps/private-api/dist/core.js'

export async function verifyPush({ root, service, api, pg, key, listen, cleanups }) {
  const dir = join(root, 'push'),
    host = digest(key.publicKey).slice(0, 16)
  const db = await openPushDatabase({ dataDir: dir, databaseUrl: pg?.push })
  cleanups.push(() => db.close())
  const mTLS = await listen(pushAdmin(dir, db).listen(0, '127.0.0.1'))
  service.pushControl = pushControl(join(root, 'api'), mTLS.replace('http:', 'https:'))
  const apns = [],
    fcm = []
  const config = {
    mode: 'active',
    privateDeployment: true,
    port: 0,
    publicUrl: service.origins.push,
    dataDir: dir,
    databasePoolMax: 10,
    trustedProxyHops: 0,
    apnsTopic: 'test.p0.app',
    fcmProjectId: 'test-not-real',
    apns: {
      keyPem: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
        type: 'pkcs8',
        format: 'pem'
      }),
      keyId: 'SYNTHETIC1',
      teamId: 'SYNTHETIC2'
    }
  }
  const push = createPushServer(config, db, {
    apnsTransport: async (req) => {
      apns.push(req.headers['apns-topic'])
      return { status: 200, body: '' }
    },
    fcmAccessToken: async () => id(),
    fcmTransport: async (req) => {
      fcm.push(req.url)
      return { status: 200, body: '{}' }
    }
  })
  cleanups.push(async () => {
    await push.worker.stop()
    push.closeTransports()
  })
  const endpoint = await listen(push.server.listen(0, '127.0.0.1'))
  async function signIn(status) {
    const challenge = await api(
      '/v1/host/challenge',
      { v: 1, hostPublicKeyB64: Buffer.from(key.publicKey).toString('base64') },
      null,
      200,
      endpoint
    )
    const proofB64 = answerPushHostChallenge(challenge, {
      gatewayOrigin: config.publicUrl,
      hostFingerprint: host,
      hostPublicKey: key.publicKey,
      hostSecretKey: key.secretKey
    })
    assert(proofB64)
    return (
      await api(
        '/v1/host/session',
        { v: 1, challengeId: challenge.challengeId, proofB64 },
        null,
        status,
        endpoint
      )
    ).sessionToken
  }
  await signIn(403)
  const admin = '/v1/web/admin/push'
  assert.equal((await api(admin)).hosts[0].state, 'pending')
  await api(admin, { host, allow: true })
  const session = await signIn(200)
  const devices = '/v1/devices'
  const ios = await api(
    devices,
    {
      v: 1,
      deviceId: id(),
      platform: 'ios',
      apnsEnvironment: 'sandbox',
      token: randomBytes(32).toString('hex')
    },
    session,
    200,
    endpoint
  )
  const android = await api(
    devices,
    { v: 1, deviceId: id(), platform: 'android', token: id() },
    session,
    200,
    endpoint
  )
  const send = async (seq) => {
    const batch = await api(
      '/v1/send',
      {
        v: 1,
        registrationIds: [ios.registrationId, android.registrationId],
        notification: {
          notificationId: 'demo',
          notificationSeq: seq,
          notificationEpoch: 'test',
          source: 'agent-task-complete',
          agentState: 'finished',
          title: 'Testing',
          body: 'Synthetic'
        }
      },
      session,
      200,
      endpoint
    )
    assert(batch.results.every((r) => r.status === 'queued'))
  }
  await send(1)
  await send(1)
  await push.worker.runDue()
  assert.deepEqual(apns, [config.apnsTopic])
  assert.deepEqual(fcm, ['https://fcm.googleapis.com/v1/projects/test-not-real/messages:send'])
  await send(2)
  const deleted = await fetch(`${endpoint}${devices}/${ios.registrationId}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${session}` }
  })
  assert.equal(deleted.status, 204)
  await push.worker.runDue()
  assert.equal(apns.length, 1)
  assert.equal(fcm.length, 2)
  await api(admin, { host, allow: false })
  await api(devices, null, session, 401, endpoint)
  await signIn(403)
  assert.equal((await db.query('SELECT * FROM push_devices')).length, 0)
  console.log(
    'OK: Push host proof / mTLS approval / durable queue / deduplication / unlink / revoke (APNs and FCM transports simulated)'
  )
}
