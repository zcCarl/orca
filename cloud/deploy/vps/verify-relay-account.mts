import assert from 'node:assert/strict'
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export function temporaryStore() {
  const key = randomBytes(32)
  return {
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'host-key', warning: 'Synthetic, process-local key' }),
    encryptString(value) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()])
    },
    decryptString(bytes) {
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      decipher.setAuthTag(bytes.subarray(-16))
      return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString()
    }
  }
}

export function prepareBrokerAccount(client, config, { root, base, account, cleanups }) {
  const dir = join(root, 'broker-profile')
  const previous = client.hasSecretStore() ? client.getSecretStore() : null
  const http = client.getMainHttpClient()
  const initialAccess = account.accessToken
  const initialRefresh = account.refreshToken
  let requests = 0
  let successor
  let secondary
  let restored = false
  const restore = () => {
    if (restored) return
    restored = true
    client.setMainHttpClient(http)
    if (previous) client.setSecretStore(previous)
    else client._resetSecretStoreForTests()
  }
  cleanups.push(restore)
  client.setSecretStore(temporaryStore())
  const local = client.ensureActiveOrcaProfile(dir)
  const profileId = client.createCloudLinkedOrcaProfileRecord(account.cloud, {}, dir).profile.id
  client.signInCloudSession(profileId, dir, account)
  client.setActiveOrcaProfile(profileId, dir)
  const active = client.ensureActiveOrcaProfile(dir)
  assert.equal(active.profile.id, profileId)
  const path = client.getOrcaCloudSessionPath(profileId, dir)
  assert.equal(config.refreshEndpoint, client.origins.auth + '/v1/desktop/auth/refresh')
  client.setMainHttpClient({
    proxySession: () => null,
    async fetch(url, init) {
      assert.equal(init.method, 'POST')
      assert.equal(init.credentials, 'omit')
      if (url === config.logoutEndpoint) {
        assert.equal(url, client.origins.auth + '/v1/desktop/auth/logout')
        assert(new Headers(init.headers).get('authorization') === 'Bearer ' + secondary.accessToken)
        return loginFetch(base + new URL(url).pathname, { ...init, redirect: 'error' })
      }
      if (url === config.profileEndpoint) {
        assert.equal(url, client.origins.auth + '/v1/desktop/auth/profile')
        assert(new Headers(init.headers).get('authorization') === 'Bearer ' + account.accessToken)
        return loginFetch(base + new URL(url).pathname, { ...init, redirect: 'error' })
      }
      assert.equal(url, config.refreshEndpoint)
      assert(JSON.parse(init.body).refreshToken === initialRefresh)
      assert(++requests <= 2)
      const response = await loginFetch(base + new URL(url).pathname, {
        ...init,
        redirect: 'error'
      })
      assert.equal(response.status, 200)
      if (requests === 1) {
        successor = await response.json()
        throw new TypeError('Synthetic response lost after rotation')
      }
      return response
    }
  })
  const read = (origin) => client.readRelayAuthContext(config, dir, origin)
  const rotate = async (origin) => {
    const [context, b] = await Promise.all([
      read(origin),
      client.readFreshOrcaCloudSession(config, active, dir)
    ])
    assert(context?.relayEntitled)
    assert.equal(b.status, 'found')
    assert.equal(requests, 2)
    const next = b.session
    assert(next.accessToken === context.accessToken && next.accessToken !== initialAccess)
    assert(next.refreshToken !== initialRefresh)
    assert(
      next.accessToken === successor.accessToken && next.refreshToken === successor.refreshToken
    )
    assert(next.expiresAt > Date.now() + 60_000)
    const persisted = client.readCloudSession(profileId, dir)
    assert.equal(persisted.status, 'found')
    assert(persisted.session.refreshToken === next.refreshToken)
    const bytes = await readFile(path)
    assert(!bytes.includes(next.accessToken) && !bytes.includes(next.refreshToken))
    const reloaded = client.ensureActiveOrcaProfile(dir)
    assert.equal(reloaded.profile.cloud?.userId, account.cloud.userId)
    assert.equal(reloaded.profile.cloud?.cloudProfileId, account.cloud.cloudProfileId)
    assert.equal(reloaded.profile.cloud?.activeOrgId, account.cloud.activeOrgId)
    const fresh = await client.readFreshOrcaCloudSession(config, reloaded, dir)
    assert.equal(fresh.status, 'found')
    assert(fresh.session.accessToken === next.accessToken)
    assert.equal(requests, 2)
    for (const [token, code] of [
      [initialAccess, 401],
      [next.accessToken, 200]
    ]) {
      const response = await loginFetch(base + '/v1/desktop/auth/capabilities', {
        method: 'POST',
        redirect: 'error',
        body: '{}',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
      })
      await response.arrayBuffer()
      assert.equal(response.status, code)
    }
    account.accessToken = next.accessToken
    account.refreshToken = next.refreshToken
    account.expiresAt = next.expiresAt
    console.log(
      'OK: desktop refresh coalesced / lost first response / same successor recovered / sealed synthetic profile / old access 401, new 200'
    )
    return context
  }
  let due = false
  return {
    restore,
    expireLocalCopy() {
      assert.equal(requests, 0)
      client.signInCloudSession(profileId, dir, { ...account, expiresAt: Date.now() + 30_000 })
      due = true
    },
    async readContext(origin) {
      assert(!origin || origin === client.origins.auth)
      if (!due) return read(origin)
      due = false
      return rotate(origin)
    },
    async switchProfile() {
      const stored = client.readCloudSession(profileId, dir)
      assert.equal(stored.status, 'found')
      const other = await client.createOrcaCloudProfile(config, stored.session, {
        orgId: account.cloud.activeOrgId,
        name: 'Synthetic separate desktop'
      })
      assert.equal(other.cloud.userId, account.cloud.userId)
      assert.notEqual(other.cloud.cloudProfileId, account.cloud.cloudProfileId)
      assert(
        other.accessToken !== account.accessToken && other.refreshToken !== account.refreshToken
      )
      const record = client.createCloudLinkedOrcaProfileRecord(other.cloud, {}, dir)
      client.signInCloudSession(record.profile.id, dir, other)
      secondary = { id: record.profile.id, accessToken: other.accessToken }
      client.setActiveOrcaProfile(record.profile.id, dir)
      assert.equal(client.ensureActiveOrcaProfile(dir).profile.id, record.profile.id)
      return other
    },
    switchLocal() {
      client.setActiveOrcaProfile(local.profile.id, dir)
      assert.equal(client.ensureActiveOrcaProfile(dir).profile.cloud, undefined)
      const stored = client.readCloudSession(profileId, dir)
      assert(stored.status === 'found' && stored.session.refreshToken === account.refreshToken)
    },
    async logoutSecondary() {
      const stored = client.readCloudSession(secondary.id, dir)
      assert.equal(stored.status, 'found')
      await client.revokeOrcaCloudSession(config, stored.session)
      client.signOutCloudSession(secondary.id, dir)
      assert(client.readCloudSession(secondary.id, dir).status !== 'found')
      for (const [token, status] of [
        [secondary.accessToken, 401],
        [account.accessToken, 200]
      ]) {
        const res = await loginFetch(base + '/v1/desktop/auth/capabilities', {
          method: 'POST',
          redirect: 'error',
          body: '{}',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
        })
        await res.arrayBuffer()
        assert.equal(res.status, status)
      }
      console.log(
        'OK: secondary profile signed out / revoked 401 / original profile still active 200'
      )
    }
  }
}
import { loginFetch } from './verify-relay-edge.mjs'
