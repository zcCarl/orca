import { verifyEncryptedRelay } from './verify-encrypted-relay.mts'
import { launchApprovalBrowser } from './verify-edge-approval.mjs'
import { verifyDistribution } from './verify-distribution.mts'
import { verifyProjects } from './verify-projects.mts'
// Local acceptance journey. All identifiers, credentials and stores come from this run only.
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import nacl from 'tweetnacl'
import { verifyRecovery } from './verify-recovery.mjs'
import { operatorChecks } from './verify-operator.mjs'
import { verifySupport } from './verify-support.mts'
import { verifyConnector } from './verify-connector.mts'
import { attachWake } from '../../apps/private-api/dist/connector/wake.js'
import { verifySharing } from './verify-sharing.mts'
import { verifyPush } from './verify-push.mts'
import { isolatedPostgres } from './isolated-postgres.mjs'
import { initialize } from './init.mjs'
import { cleanup } from '../../apps/private-api/dist/schema.js'
import { privateApi } from '../../apps/private-api/dist/app.js'
import { openService } from '../../apps/private-api/dist/service.js'
import { bootstrap } from '../../apps/private-api/dist/web.js'
import { digest, otp, id } from '../../apps/private-api/dist/core.js'
import { grantListener } from '../../apps/private-api/dist/grants.js'
import { startRelayProcess } from './verify-relay-process.mjs'
import {
  createRelayEdge,
  loginFetch,
  relayFetch,
  relaySocket,
  verifyRelayEdge
} from './verify-relay-edge.mjs'
import { createRequire } from 'node:module'
import { answerRelayHostChallenge } from '../../../src/main/runtime/mobile-cloud-relay/control-channel/relay-host-proof.ts'

if (
  process.env.PRIVATE_OBJECTS ||
  process.env.PRIVATE_RELEASES ||
  process.env.SMTP_URL ||
  process.env.DATABASE_URL ||
  process.env.NODE_ENV === 'production'
)
  throw new Error('Use a clean environment')
const { serve } = createRequire(new URL('../../apps/private-api/package.json', import.meta.url))(
  '@hono/node-server'
)
const dir = mkdtempSync(join(tmpdir(), 'private-journey-'))
const root = join(dir, 'instance')
const sockets = [],
  servers = [],
  cleanups = []
const loop = '127.0.0.1'
async function listen(server) {
  const clients = new Set<import('node:net').Socket>()
  server.on('connection', (socket) => {
    clients.add(socket)
    socket.once('close', () => clients.delete(socket))
  })
  servers.push({ server, clients })
  if (!server.listening) await once(server, 'listening')
  return `http://${loop}:${server.address().port}`
}
async function next(ws, stage) {
  const signal = AbortSignal.timeout(8000)
  for (;;) {
    const [value] = await once(ws, 'message', { signal }).catch(() => {
      throw new Error(`No frame: ${stage}`)
    })
    if (stage === 'bytes') return value
    const frame = JSON.parse(value.toString())
    if (frame.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', t: frame.t }))
      continue
    }
    assert.equal(frame.type, stage)
    return frame
  }
}
async function dial(url, token) {
  const ws = relaySocket(url, token ? { headers: { Authorization: `Bearer ${token}` } } : {})
  sockets.push(ws)
  await once(ws, 'open', { signal: AbortSignal.timeout(4000) })
  return ws
}
const journeyErrors: unknown[] = []
try {
  initialize(root, 'p0.test', 'usercontent.test', process.env.OPENSSL_BIN)
  const apiDir = join(root, 'api')
  const pg = await isolatedPostgres(dir, cleanups)
  const service = await openService(apiDir, pg?.api)
  let recovered = false
  if (pg)
    cleanups.push(async () => {
      if (recovered) await verifyRecovery(pg, root, service)
    })
  cleanups.push(() => service.db.close())
  const backend = serve({ fetch: privateApi(service).fetch, hostname: loop, port: 0 })
  const base = await listen(backend)
  cleanups.push(await attachWake(backend, service))
  await verifyDistribution({ service, root, base, dir })
  const grants = await listen(grantListener(apiDir, service.db).listen(0, loop))
  const host = 'https://relay.p0.test'
  const relayEnv = {
    ORCA_RELAY_ROLE: 'combined',
    ORCA_RELAY_DATA_DIR: join(root, 'relay'),
    DATABASE_URL: pg?.relay,
    ORCA_RELAY_DEPLOYMENT: 'vps',
    ORCA_RELAY_VPS_TLS_DIR: join(root, 'relay'),
    ORCA_RELAY_GRANTS_URL: `${grants.replace('http:', 'https:')}/grants`,
    ORCA_RELAY_PUBLIC_URL: host,
    ORCA_RELAY_CELL_URL: host,
    ORCA_RELAY_AUTH_ISSUER: service.issuer,
    ORCA_RELAY_JWKS_URL: `${base}/.well-known/jwks.json`,
    ORCA_RELAY_ASSIGNMENT_SIGNING_KEY: id()
  }
  const throughEdge = await createRelayEdge(dir, cleanups, base)
  let operatorPort
  const startRelay = async () => {
    const child = await startRelayProcess(relayEnv, cleanups)
    operatorPort = child.operatorPort
    return throughEdge(child)
  }
  const operator = operatorChecks(root, Number(new URL(grants).port), () => operatorPort)
  let { endpoint, wsUrl, stopRelay } = await startRelay()
  let cookie = ''
  async function api(path, body, token, expected = 200, origin = base) {
    const login =
      origin === base &&
      /^\/(?:v1\/(?:web|desktop|server-sign-in)\/|console\/ticket(?:\?|$))/.test(path)
    const sendRequest = origin === endpoint ? relayFetch : login ? loginFetch : fetch
    const response = await sendRequest(origin + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Origin: service.issuer,
        ...(origin === base && cookie ? { Cookie: cookie } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(7000)
    })
    if (response.headers.has('set-cookie'))
      cookie = response.headers.get('set-cookie').split(';')[0]
    if (response.status === 303 && expected === 303)
      return new URL(response.headers.get('location'), service.issuer)
    const value = await response.json().catch(() => ({}))
    if (response.status !== expected)
      throw new Error(
        `Unexpected ${response.status} ${value.error ?? ''} for ${path.split('?')[0]} (wanted ${expected})`
      )
    return value
  }
  const link = new URL(await bootstrap(service, 'owner@example.test'))
  const token = new URLSearchParams(link.hash.slice(1)).get('invitation')
  const invite = await api('/v1/web/invitation', { token })
  const ownerPassword = id()
  const enrolledAt = Math.floor(Date.now() / 30000)
  await api('/v1/web/accept', {
    token,
    password: ownerPassword,
    otp: otp(invite.secret, enrolledAt)
  })
  const { orgId } = await api('/v1/web/teams', { name: 'Test team' })
  const owner = await api('/v1/web/me')
  await api(`/v1/web/orgs/${orgId}/members/remove`, { userId: owner.uid }, null, 409)
  const auth = '/v1/desktop/auth/'
  const verifier = randomBytes(32).toString('base64url')
  const binding = {
    clientId: 'orca-desktop',
    localProfileId: id(),
    codeChallengeMethod: 'S256',
    codeChallenge: digest(verifier),
    nonce: id(),
    state: id(),
    scope: 'openid profile email offline_access'
  }
  const approvals = await launchApprovalBrowser({
    issuer: service.issuer,
    state: binding.state,
    email: owner.email,
    password: ownerPassword,
    enrolledAt,
    secret: invite.secret,
    cleanups
  })
  const query = new URLSearchParams({
    client_id: binding.clientId,
    response_type: 'code',
    redirect_uri: approvals?.redirectUri ?? 'http://127.0.0.1:43119/auth/callback',
    state: binding.state,
    nonce: binding.nonce,
    scope: binding.scope,
    code_challenge: binding.codeChallenge,
    code_challenge_method: 'S256',
    local_profile_id: binding.localProfileId
  })
  const browser = await api(auth + 'authorize?' + query, null, null, 303)
  const decision = approvals
    ? await approvals.desktop(browser)
    : await api('/v1/web/approve', { rid: browser.searchParams.get('request'), allow: true })
  const exchange = {
    code: new URL(decision.redirect).searchParams.get('code'),
    codeVerifier: verifier,
    nonce: binding.nonce,
    state: binding.state,
    redirectUri: query.get('redirect_uri'),
    localProfileId: binding.localProfileId
  }
  await api(auth + 'session', { ...exchange, nonce: id() }, null, 401)
  const desktop = await api(auth + 'session', exchange)
  await api(auth + 'session', exchange, null, 401)
  const [first, second] = await Promise.all(
    [1, 2].map(() => api(auth + 'refresh', { refreshToken: desktop.refreshToken }))
  )
  assert(first.refreshToken === second.refreshToken && first.refreshToken !== desktop.refreshToken)
  const remote = '/v1/server-sign-in/requests'
  const req = await api(
    remote,
    { ...binding, clientId: 'orca-server', machineLabel: 'CI', machinePlatform: 'linux' },
    null,
    201
  )
  await api(remote + '/poll', { requestId: req.requestId, claimToken: id() }, null, 404)
  if (approvals) await approvals.server(req)
  else await api('/v1/web/approve', { rid: req.requestId, allow: true })
  const approved = await api(remote + '/poll', req)
  assert.equal(approved.status, 'approved')
  const headless = await api(auth + 'session', {
    ...exchange,
    code: approved.code,
    redirectUri: approved.redirectUri
  })
  assert(headless.cloud.cloudProfileId !== first.cloud.cloudProfileId)
  console.log(
    'OK: bootstrap / MFA / org owner / PKCE binding / single use / parallel refresh / server approval'
  )
  const team2 = await api('/v1/web/teams', { name: 'Second' })
  const adminCookie = cookie
  const auditMail = 'disposable@example.test'
  const disposable = await api(`/v1/web/orgs/${orgId}/invites`, {
    email: auditMail,
    role: 'member'
  })
  cookie = ''
  await api('/v1/web/accept', {
    token: new URLSearchParams(new URL(disposable.url).hash.slice(1)).get('invitation'),
    password: id()
  })
  const temporary = await api('/v1/web/me')
  const larkPath = '/v1/web/admin/lark'
  const temporaryCookie = cookie
  cookie = adminCookie
  await api(larkPath, { uid: temporary.uid, allow: true })
  cookie = temporaryCookie
  const manual = new URLSearchParams(query)
  const manualUri = service.issuer + auth + 'server-sign-in/code'
  manual.set('client_id', 'orca-server')
  manual.set('redirect_uri', manualUri)
  const approval = await api(auth + 'authorize?' + manual, null, null, 303)
  const final = new URL(
    (await api('/v1/web/approve', { rid: approval.searchParams.get('request'), allow: true }))
      .redirect
  )
  assert.equal((await loginFetch(base + final.pathname + final.search)).status, 200)
  const local = await api(auth + 'session', {
    ...exchange,
    code: final.searchParams.get('code'),
    redirectUri: manualUri
  })
  await api(final.pathname + final.search, null, null, 410)
  const deletion = '/v1/desktop/account/deletion',
    confirm = { email: auditMail, refreshToken: local.refreshToken }
  assert.equal((await api(deletion, null, local.accessToken)).blocked, true)
  await api(deletion, confirm, local.accessToken, 409)
  await api(`/v1/web/orgs/${orgId}/members/remove`, { userId: temporary.uid })
  const ticket = new URL((await api('/v1/desktop/console/ticket', {}, local.accessToken)).url)
  await api(ticket.pathname + ticket.search, null, null, 303)
  await api(ticket.pathname + ticket.search, null, null, 410)
  assert.equal((await api('/v1/web/me')).verified, false)
  await api('/v1/web/revoke', { all: true }, null, 401)
  assert.equal((await api(deletion, confirm, local.accessToken)).status, 'deleting')
  await api('/v1/web/me', null, null, 401)
  await api(auth + 'refresh', { refreshToken: local.refreshToken }, null, 401)
  cookie = adminCookie
  await api('/v1/web/admin/account', { uid: temporary.uid, disabled: false }, null, 403)
  await api(larkPath, { uid: temporary.uid, allow: true }, null, 403)
  assert.equal(
    (await service.db.query('SELECT uid FROM lark_allowlist WHERE uid=?', [temporary.uid])).length,
    0
  )
  assert.equal(
    Number(
      (await service.db.query('SELECT disabled FROM accounts WHERE uid=?', [temporary.uid]))[0]
        .disabled
    ),
    1
  )
  await cleanup(service.db)
  assert.equal(
    (await service.db.query('SELECT uid FROM accounts WHERE uid=?', [temporary.uid])).length,
    0
  )
  console.log(
    'OK: manual server callback / one-use console ticket / read-only session / team blocker / freeze / revoke / deferred erasure'
  )
  const address = 'member@example.test'
  const invitations = []
  for (const org of [orgId, team2.orgId]) {
    const joinTeam = await api(`/v1/web/orgs/${org}/invites`, { email: address, role: 'member' })
    invitations.push(new URLSearchParams(new URL(joinTeam.url).hash.slice(1)).get('invitation'))
  }
  cookie = ''
  const password = id()
  await api('/v1/web/accept', { token: invitations[0], password })
  await api('/v1/web/accept', { token: invitations[1] })
  const member = await api('/v1/web/me')
  assert.equal(member.teams.length, 2)
  await api('/v1/web/admin', null, null, 403)
  const hostReq = await api(
    remote,
    { ...binding, clientId: 'orca-server', machineLabel: 'Laptop', machinePlatform: 'windows' },
    null,
    201
  )
  await api('/v1/web/approve', { rid: hostReq.requestId, allow: true })
  const ok = await api(remote + '/poll', hostReq)
  const peer = await api(auth + 'session', {
    ...exchange,
    code: ok.code,
    redirectUri: ok.redirectUri
  })
  await api(auth + 'org', { orgId }, peer.accessToken)
  await api(`/v1/web/orgs/${orgId}/members/role`, { userId: member.uid, role: 'owner' }, null, 403)
  await api('/v1/web/admin/support', null, null, 403)
  await api('/v1/web/project-grants?orgId=' + orgId, null, null, 403)
  const memberCookie = cookie
  const larkFlag = async (token) =>
    (await api(auth + 'capabilities', {}, token)).capabilities.flags['bots.larkConnector']
  const grantLark = { uid: member.uid, allow: true }
  assert.equal(await larkFlag(peer.accessToken), false)
  await api(larkPath, grantLark, null, 403)
  cookie = adminCookie
  await api(larkPath, { uid: member.uid, allow: 'false' }, null, 400)
  await api(larkPath, grantLark)
  await api(larkPath, grantLark)
  assert.equal(await larkFlag(peer.accessToken), true)
  assert.equal(await larkFlag(first.accessToken), false)
  await api(larkPath, { uid: member.uid, allow: false })
  assert.equal(await larkFlag(peer.accessToken), false)
  const actions = (await api('/v1/web/admin')).events.filter(
    (e) => e.subject === member.uid && e.actor === owner.uid && e.action.startsWith('lark_')
  )
  assert.deepEqual(actions.map((e) => e.action).sort(), ['lark_allowed', 'lark_revoked'])
  const policy = {
    relay: true,
    report: false,
    plugins: { curated: true, community: false, memberSources: false }
  }
  await api(`/v1/web/orgs/${team2.orgId}/policy`, policy)
  const restricted = (await api(auth + 'capabilities', {}, peer.accessToken)).capabilities.flags
  assert.equal(restricted['plugins.official'], true)
  assert.equal(restricted['plugins.community'], false)
  assert.equal(restricted['plugins.memberSources'], false)
  assert.equal(
    (await api('/v1/web/me')).teams.find((t) => t.orgId === team2.orgId).plugins.community,
    false
  )
  await operator.checkAuthentication()
  await verifyProjects({ api, orgId, otherOrg: team2.orgId, first, peer, base, listen, root })
  await verifySupport({ service, base, api, dir })
  await verifyConnector({ service, base, dir, first, peer, api, orgId, otherOrg: team2.orgId })
  await verifySharing({
    api,
    root,
    service,
    base,
    token: first.accessToken,
    other: headless.accessToken,
    peer: peer.accessToken,
    orgId,
    otherOrg: team2.orgId
  })
  await api(`/v1/web/orgs/${orgId}/members/remove`, { userId: member.uid })
  await api(auth + 'org', { orgId }, peer.accessToken, 403)
  const remaining = await api(auth + 'capabilities', {}, peer.accessToken)
  assert.equal(remaining.organizations.length, 1)
  assert.equal(remaining.organizations[0].orgId, team2.orgId)
  await api(larkPath, grantLark)
  await api('/v1/web/admin/account', { uid: member.uid, disabled: true })
  await api(larkPath, grantLark, null, 403)
  assert.equal((await api('/v1/web/admin')).users.find((u) => u.uid === member.uid).lark, 0)
  console.log(
    'OK: Lark default off / admin only / scoped to account / idempotent audit / revoke / disable and freeze clear grants'
  )
  await api(auth + 'refresh', { refreshToken: peer.refreshToken }, null, 401)
  cookie = memberCookie
  await api('/v1/web/me', null, null, 401)
  cookie = adminCookie
  console.log(
    'OK: two accounts, two teams / role protection / member removal / disable revokes web and desktop'
  )
  const key = nacl.box.keyPair()
  await verifyPush({ root, service, api, pg, key, listen, cleanups })
  const relayHostId = digest(key.publicKey).slice(0, 16),
    hostPublicKeyB64 = Buffer.from(key.publicKey).toString('base64')
  const mintRelay = () =>
    api(auth + 'relay-token', { relayHostId, hostPublicKeyB64 }, first.accessToken)
  let minted = await mintRelay()
  const assign = (status, grant = minted) =>
    api('/v1/assign', { v: 1, relayHostId }, grant.relayToken, status, endpoint)
  const send = (socket, type, body) => socket.send(JSON.stringify({ type, ...body }))
  async function authorizeHost() {
    const allocation = await assign(200)
    assert.equal(allocation.cellUrl, host)
    await api('/v1/admin/runtime-status', null, null, 404, endpoint)
    const control = await dial(wsUrl + '/v1/host/control', minted.relayToken)
    send(control, 'host-hello', {
      v: 1,
      relayHostId,
      assignmentEpoch: allocation.assignmentEpoch,
      hostPublicKeyB64,
      appVersion: '1.4.214'
    })
    const challenge = await next(control, 'host-challenge')
    const proofB64 = answerRelayHostChallenge(challenge, {
      relayOrigin: host,
      userId: first.cloud.userId,
      profileId: first.cloud.cloudProfileId,
      organizationId: first.cloud.activeOrgId ?? '',
      relayHostId,
      hostPublicKey: key.publicKey,
      hostSecretKey: key.secretKey,
      assignmentEpoch: allocation.assignmentEpoch,
      resumeRequested: false
    })
    assert(proofB64)
    send(control, 'host-challenge-ack', { challengeId: challenge.challengeId, proofB64 })
    const ack = await next(control, 'host-hello-ack')
    return { control, ack }
  }
  let { control, ack } = await authorizeHost()
  const encrypted = await verifyEncryptedRelay({
    dir,
    brokerOptions: { root, base, account: first },
    key,
    control,
    relayHostId,
    endpoint,
    generation: ack.generation,
    next,
    send,
    cleanups,
    restart: async () => {
      const closed = once(control, 'close', { signal: AbortSignal.timeout(5000) })
      control.close()
      await closed
      sockets.splice(sockets.indexOf(control), 1)
      await stopRelay()
      ;({ endpoint, wsUrl, stopRelay } = await startRelay())
      ;({ control, ack } = await authorizeHost())
      return { endpoint, control, generation: ack.generation }
    },
    initialGrant: minted,
    assign,
    refresh: async () => (minted = await mintRelay())
  })
  sockets.push(encrypted)
  send(control, 'invite-create', { reqId: id(), relayDeviceId: id() })
  const inviteFrame = await next(control, 'invite-created')
  const phone = await dial(wsUrl + '/v1/connect/' + relayHostId)
  send(phone, 'relay-auth', { v: 1, mode: 'connect', credential: inviteFrame.inviteToken })
  const conn = await next(control, 'conn-open')
  const data = await dial(wsUrl + '/v1/host/data/' + conn.connId)
  send(data, 'host-data-auth', { v: 1, connTicket: conn.connTicket, generation: ack.generation })
  await next(phone, 'relay-hello')
  const bytes = randomBytes(64)
  data.send(bytes)
  assert(bytes.equals(await next(phone, 'bytes')))
  phone.send(bytes)
  assert(bytes.equals(await next(data, 'bytes')))
  console.log(
    'OK: JWKS / mTLS grant / assign / desktop host proof / phone invite / bidirectional sockets'
  )
  const serving = await operator.checkServing()
  const closed = Promise.all(
    sockets.map((ws) => once(ws, 'close', { signal: AbortSignal.timeout(12500) }))
  )
  await api(auth + 'logout', { refreshToken: first.refreshToken }, first.accessToken)
  await assign(401)
  await closed
  console.log('OK: logout invalidated the grant and closed the control and both mobile connections')
  await operator.checkRejected(serving)
  await stopRelay()
  ;({ endpoint, stopRelay } = await startRelay())
  await assign(401)
  await operator.checkRejected()
  await stopRelay()
  console.log('OK: third Relay process rejected the revoked grant after cold start')
  verifyRelayEdge()
  recovered = true
} catch (error) {
  journeyErrors.push(error)
  throw error
} finally {
  for (const ws of sockets) ws.terminate()
  for (const { server, clients } of servers.reverse()) {
    const closed = new Promise((resolve) => server.close(resolve))
    // HTTP closeAllConnections skips upgraded WebSockets and incomplete TLS handshakes.
    for (const socket of clients) socket.destroy()
    await closed
  }
  console.log('OK: local API, project, grant and Push listeners closed')
  const errors = []
  for (const stop of cleanups.reverse()) {
    try {
      await stop()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length)
    throw new AggregateError([...journeyErrors, ...errors], 'Local acceptance or shutdown failed')
  const target = realpathSync(dir)
  if (dirname(target) !== realpathSync(tmpdir()) || basename(target) !== basename(dir) ||
    !basename(target).startsWith('private-journey-')) {
    throw new Error('Unexpected test cleanup directory')
  }
  await rm(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
}
