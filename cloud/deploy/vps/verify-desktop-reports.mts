import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { once } from 'node:events'
import { temporaryStore } from './verify-relay-account.mts'
import { brokerBuild } from './verify-relay-broker.mts'
import { loginFetch } from './verify-relay-edge.mjs'

export async function desktopReports({ root, base, peer, orgId }) {
  const client = await brokerBuild(root, true)
  const dir = join(root, 'project-recipient', client.privateFolder)
  const prior = client.hasAppEnvironment() ? client.getAppEnvironment() : null
  try {
    client.setAppEnvironment({ getPath: () => dir, isPackaged: () => false })
    client.initDataPath()
  } finally {
    client.setAppEnvironment(prior)
  }
  const dispatcher = new client.RpcDispatcher({
    runtime: { getRuntimeId: () => 'synthetic-project-host' },
    methods: client.PROJECT_RUNTIME_METHODS
  })
  const dispatch = ({ orgId: _ignored, ...params }, transport) =>
    dispatcher.dispatch(
      { id: 'report', method: 'project.report', authToken: 'synthetic', params },
      transport
    )
  client.setSecretStore(temporaryStore())
  const local = client.ensureActiveOrcaProfile(dir).profile.id
  const profile = client.createCloudLinkedOrcaProfileRecord(
    { ...peer.cloud, activeOrgId: orgId },
    {},
    dir
  ).profile.id
  client.setActiveOrcaProfile(profile, dir)
  // Populate only the sealed file: the report reader must start without an in-memory session.
  const load = createRequire(import.meta.url)
  const bundle = load.resolve(join(root, 'project-client.cjs'))
  delete load.cache[bundle]
  load(bundle).signInCloudSession(profile, dir, peer, { requireSealed: true })
  let endpoint,
    mode = 'normal',
    mints = 0,
    reports = 0,
    aborted = false
  let lastStatus
  let delivered
  const mint = '/v1/desktop/project/identity'
  client.setMainHttpClient({
    proxySession: () => null,
    async fetch(url, init) {
      assert.equal(init.redirect, 'error')
      assert.equal(init.credentials, 'omit')
      assert.equal(init.cache, 'no-store')
      const login = url === `${client.origins.auth}${mint}`
      const header = new Headers(init.headers).get('authorization')
      assert.equal(header === `Bearer ${peer.accessToken}`, login)
      let response
      if (login) {
        mints++
        assert.equal(init.method, 'POST')
        assert.equal(JSON.parse(init.body).orgId, orgId)
        response = await loginFetch(`${base}${mint}`, init)
        lastStatus = response.status
        if (mode === 'switch') {
          client.setActiveOrcaProfile(local, dir)
        }
      } else {
        assert.equal(url, 'https://reports.p0.test/report')
        assert.equal(init.method, 'GET')
        assert.ok(header?.startsWith('Bearer '))
        delivered = header.slice(7)
        reports++
        if (mode === 'expire') {
          await once(init.signal, 'abort', { signal: AbortSignal.timeout(6000) })
          aborted = true
          return Response.json({ projectId: 'local-demo', status: 'complete' })
        }
        response = await fetch(`${endpoint}/report`, init)
      }
      return new Response(response.body, { status: response.status, headers: response.headers })
    }
  })
  const read = ({ orgId: _ignored, ...scope }) => client.readPrivateProjectReport(dir, scope)
  async function verifyInvalidSelection(service) {
    const path = join(dir, 'orca-profile-index.json')
    const original = await readFile(path, 'utf8')
    const selected = JSON.parse(original).profiles.find((p) => p.id === profile)
    assert.ok(selected)
    const backupPath = `${path}.bak`
    const backup = await readFile(backupPath, 'utf8')
    try {
      await writeFile(backupPath, original)
      for (const value of [
        '{',
        JSON.stringify({ activeProfileId: 'removed', profiles: [selected] }),
        JSON.stringify({ activeProfileId: profile, profiles: [selected, selected] })
      ]) {
        await writeFile(path, value)
        await assert.rejects(read(service), { message: 'project_context_changed' })
        assert.ok((await readFile(path, 'utf8')) === value)
        assert.ok((await readFile(backupPath, 'utf8')) === original)
      }
    } finally {
      await writeFile(path, original)
      await writeFile(backupPath, backup)
    }
  }
  return {
    async approved(service, target) {
      endpoint = target
      const before = [mints, reports]
      if (service.principalKind === 'user-workspace') {
        await verifyInvalidSelection(service)
      }
      for (const transport of [
        {
          caller: { kind: 'paired-device', deviceId: 'paired' },
          callerScope: { kind: 'runtime-paired', grants: [] }
        },
        {
          caller: { kind: 'local-cli' },
          callerScope: { kind: 'bot-share', botId: 'bot', accountId: 'other' }
        },
        { caller: { kind: 'desktop' }, plugin: { id: 'synthetic' } },
        { caller: { kind: 'desktop' }, callerScope: { kind: 'mobile' } }
      ]) {
        const rejected = await dispatch(service, transport)
        assert.equal(rejected.ok, false)
      }
      await assert.rejects(
        read({ ...service, serviceId: 'unset' }),
        /project_service_not_configured/
      )
      await assert.rejects(
        read({ ...service, serviceId: 'constructor' }),
        /project_service_not_configured/
      )
      assert.deepEqual([mints, reports], before)
      mode = 'switch'
      await assert.rejects(read(service), /project_report_unavailable/)
      assert.deepEqual([mints, reports], [before[0] + 1, before[1]])
      assert.equal(client.ensureActiveOrcaProfile(dir).profile.id, local)
      client.setActiveOrcaProfile(profile, dir)
      mode = 'normal'
      const kind = service.principalKind === 'bot' ? 'desktop' : 'local-cli'
      const reply =
        service.principalKind === 'user-workspace'
          ? await (await import('./verify-report-cli.mts')).verifyReportCli(client, dir, service)
          : await dispatch(service, { caller: { kind }, callerScope: { kind: 'owner' } })
      assert.equal(reply.ok, true, reply.error?.code)
      assert.deepEqual(reply.result, { projectId: 'local-demo', status: 'complete' })
      assert.ok(!JSON.stringify(reply).includes(delivered))
      assert.deepEqual([mints, reports], [before[0] + 2, before[1] + 1])
      assert.equal(lastStatus, 200)
      if (service.principalKind === 'user-workspace') {
        console.log(
          'OK: project client cold sealed read / invalid, removed and duplicate active profile denied without fallback, repair or request'
        )
      }
      return delivered
    },
    async revoked(service) {
      lastStatus = undefined
      const before = [mints, reports]
      await assert.rejects(read(service), /project_report_unavailable/)
      assert.equal(lastStatus, 403)
      assert.deepEqual([mints, reports], [before[0] + 1, before[1]])
    },
    async expire(service) {
      mode = 'expire'
      client.expireSoon()
      await assert.rejects(read(service), /project_report_unavailable/)
      assert.ok(aborted && client.privateInstanceExpired())
      const before = [mints, reports]
      await assert.rejects(read(service), /project_service_not_configured/)
      assert.deepEqual([mints, reports], before)
      console.log(
        'OK: desktop project reports / local CLI and desktop RpcDispatcher / paired, mobile, shared and plugin calls refused / three principals / account switch / revocation / expired in-flight and retry refused'
      )
    }
  }
}
