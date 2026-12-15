import assert from 'node:assert/strict'
import { verify, createPublicKey } from 'node:crypto'
import { createServer } from 'node:http'
import { projectAuthorizer } from './project-authorizer.mjs'
import { desktopReports } from './verify-desktop-reports.mts'
import { buildProjectOidcSubject } from '../../../src/shared/project/cloud/project-cloud-oidc-contract.ts'

export async function verifyProjects({ api, orgId, first, peer, otherOrg, base, listen, root }) {
  const desktop = await desktopReports({ root, base, peer, orgId })
  const issuer = 'https://oidc.p0.test'
  const discovery = await api('/.well-known/openid-configuration')
  assert.equal(discovery.issuer, issuer)
  assert.equal(discovery.jwks_uri, issuer + '/jwks')
  const [key] = (await api('/jwks')).keys
  assert.notEqual(key.kid, (await api('/.well-known/jwks.json')).keys[0].kid)
  assert(!key.d)
  const path = '/v1/web/project-grants',
    mint = '/v1/desktop/project/identity'
  const index = await api(path + '?orgId=' + orgId)
  const sessionId = index.devices.find((v) => v.email === peer.cloud.email).sid
  for (const principalKind of ['user-workspace', 'bot', 'snapshot-build']) {
    const request = { orgId, projectId: 'local-demo', principalKind, principalId: 'example-host' }
    await api(mint, request, peer.accessToken, 403)
    const { gid } = await api(path, { ...request, sessionId, days: 1 })
    await api(mint, request, first.accessToken, 403)
    await api(mint, { ...request, orgId: otherOrg }, peer.accessToken, 403)
    await api(mint, { ...request, projectId: 'another' }, peer.accessToken, 403)
    const result = await api(mint, request, peer.accessToken)
    const [h, p, sig] = result.id_token.split('.')
    const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString())
    assert.equal(decode(h).kid, key.kid)
    assert(
      verify(
        'sha256',
        Buffer.from(h + '.' + p),
        { key: createPublicKey({ key, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
        Buffer.from(sig, 'base64url')
      )
    )
    const claims = decode(p)
    assert.equal(claims.iss, issuer)
    assert.equal(claims.aud, 'sts.amazonaws.com')
    assert.equal(claims.sub, buildProjectOidcSubject(request))
    assert.equal(claims.exp - claims.iat, 300)
    const service = { ...request, serviceId: 'build-reports' }
    await api(mint, service, peer.accessToken, 403)
    const approve = async () => api(path, { ...service, sessionId, days: 1 })
    await approve()
    await api(mint, request, peer.accessToken, 403)
    await api(mint, { ...service, serviceId: 'different' }, peer.accessToken, 403)
    const verifyPath = '/v1/project/verify'
    const send = async (url, init) => {
      assert.equal(url, issuer + verifyPath)
      assert.equal(init.redirect, 'error')
      assert.equal(init.credentials, 'omit')
      const response = await fetch(base + verifyPath, init)
      return new Response(response.body, { status: response.status, headers: response.headers })
    }
    const authorized = projectAuthorizer({ ...service, issuer }, send)
    const endpoint = await listen(
      createServer(async (req, res) => {
        if (req.url !== '/report' || !(await authorized(req.headers.authorization))) {
          res.writeHead(403).end()
          return
        }
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ projectId: service.projectId, status: 'complete' }))
      }).listen(0, '127.0.0.1')
    )
    const report = async (token, status) => {
      const response = await fetch(endpoint + '/report', {
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(8000)
      })
      assert.equal(response.status, status)
      if (status === 200)
        assert.deepEqual(await response.json(), { projectId: 'local-demo', status: 'complete' })
      else assert.equal(await response.text(), '')
    }
    await report(result.id_token, 403)
    const business = { id_token: await desktop.approved(service, endpoint) }
    await api(verifyPath, { ...service, projectId: 'another' }, business.id_token, 401)
    await api(verifyPath, { ...service, serviceId: 'different' }, business.id_token, 401)
    const denied = projectAuthorizer({ ...service, issuer }, async () => {
      throw new Error('offline')
    })
    assert.equal(await denied(`Bearer ${business.id_token}`), false)
    const padded = projectAuthorizer({ ...service, issuer }, async (url, init) => {
      const response = await send(url, init)
      assert.equal(response.status, 200)
      return new Response((await response.text()) + ' '.repeat(4096), {
        headers: { 'content-type': 'application/json' }
      })
    })
    assert.equal(await padded(`Bearer ${business.id_token}`), false)
    await api(path, { ...request, sessionId, days: 1 })
    await report(business.id_token, 403)
    await api(mint, service, peer.accessToken, 403)
    const awsAgain = await api(mint, request, peer.accessToken)
    assert.equal(decode(awsAgain.id_token.split('.')[1]).aud, 'sts.amazonaws.com')
    const other = { ...service, serviceId: 'release-reports' }
    await api(path, { ...other, sessionId, days: 1 })
    const alternate = await api(mint, other, peer.accessToken)
    await report(alternate.id_token, 403)
    await api(verifyPath, other, alternate.id_token)
    const replacement = await approve()
    assert.notEqual(replacement.gid, gid)
    await api(verifyPath, other, alternate.id_token, 403)
    await report(business.id_token, 403)
    const current = await api(mint, service, peer.accessToken)
    await report(current.id_token, 200)
    if (principalKind === 'bot') {
      for (const target of [otherOrg, orgId])
        await api('/v1/desktop/auth/org', { orgId: target }, peer.accessToken)
    } else await api(path, { orgId, revoke: replacement.gid })
    await report(current.id_token, 403)
    await desktop.revoked(service)
    await api(mint, request, peer.accessToken, 403)
    const renewed = await approve()
    assert.notEqual(renewed.gid, replacement.gid)
    await report(current.id_token, 403)
    await report((await api(mint, service, peer.accessToken)).id_token, 200)
    if (principalKind === 'snapshot-build') await desktop.expire(service)
    await api(path, { orgId, revoke: renewed.gid })
  }
  console.log(
    'OK: project report HTTP / service to AWS to other service / no revival after reapproval / oversized and offline decisions denied'
  )
  console.log(
    'OK: separate OIDC discovery, ES256 JWKS / owner grant / three principal kinds / scope isolation / expiry / revoke and org change'
  )
}
