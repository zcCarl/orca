import { checkManifestBoundary } from './site-boundary.mjs'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { createHash, verify, createPublicKey } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'

const digest = (value) => createHash('sha256').update(value).digest('hex')
export function compileInstance(directory, pin, mobileId, { envelope, allowExpired = false } = {}) {
  const configKey = readFileSync(join(directory, 'config.pub'), 'utf8').trim()
  const { payload, signature } =
    envelope ?? JSON.parse(readFileSync(join(directory, 'instance.json'), 'utf8'))
  if (
    JSON.stringify({ payload, signature }).length > 32768 ||
    !/^[-_A-Za-z0-9]+$/.test(payload) ||
    !/^[-_A-Za-z0-9]+$/.test(signature)
  ) {
    throw new Error('Invalid configuration envelope')
  }
  const bytes = Buffer.from(payload, 'base64url')
  if (
    pin !== digest(configKey) ||
    createPublicKey(configKey).asymmetricKeyType !== 'ed25519' ||
    !verify(null, bytes, configKey, Buffer.from(signature, 'base64url'))
  ) {
    throw new Error('Untrusted instance manifest')
  }
  const { schema, revision, instanceId, issuer, origins, releaseKey } = JSON.parse(bytes.toString())
  if (
    schema !== 1 ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !/^[\w-]{1,64}$/.test(instanceId) ||
    !issuer ||
    issuer !== origins.auth ||
    createPublicKey(releaseKey).asymmetricKeyType !== 'ed25519'
  ) {
    throw new Error('Invalid instance')
  }
  for (const slot of [
    'auth',
    'console',
    'relay',
    'push',
    'connector',
    'share',
    'content',
    'distribution',
    'support',
    'projectOidc'
  ]) {
    const address = origins[slot],
      url = new URL(address)
    if (
      url.protocol !== 'https:' ||
      url.origin !== address ||
      url.hostname.endsWith('.') ||
      /(^|\.)(?:onorca|orca)\.dev$/.test(url.hostname)
    ) {
      throw new Error(`Invalid service origin: ${slot}`)
    }
  }
  if (
    origins.auth !== origins.console ||
    origins.support !== issuer ||
    new Set(
      ['auth', 'relay', 'push', 'connector', 'share', 'content', 'distribution', 'projectOidc'].map(
        (k) => origins[k]
      )
    ).size !== 8
  ) {
    throw new Error('Require separate service origins')
  }
  const { alternates = {}, expiresAt, projectReports = {} } = JSON.parse(bytes.toString())
  if (
    expiresAt !== undefined &&
    (!Number.isSafeInteger(expiresAt) || (!allowExpired && expiresAt <= Date.now()))
  ) {
    throw new Error('Expired deployment')
  }
  const used = new Set(Object.values(origins))
  for (const [key, values] of Object.entries(alternates)) {
    if (
      !['relay', 'connector', 'push'].includes(key) ||
      !Array.isArray(values) ||
      values.length > 16
    ) {
      throw new Error('Invalid alternates')
    }
    for (const value of values) {
      const u = new URL(value)
      if (
        u.origin !== value ||
        u.protocol !== 'https:' ||
        u.hostname.endsWith('.') ||
        /(^|\.)(?:onorca|orca)\.dev$/.test(u.hostname) ||
        used.has(value)
      ) {
        throw new Error('Unsafe alternate')
      }
      used.add(value)
    }
  }
  if (
    !projectReports ||
    typeof projectReports !== 'object' ||
    Array.isArray(projectReports) ||
    Object.keys(projectReports).length > 32
  ) {
    throw new Error('Invalid project reports')
  }
  for (const [service, origin] of Object.entries(projectReports)) {
    if (
      !/^[a-zA-Z0-9_-]{1,128}$/.test(service) ||
      typeof origin !== 'string' ||
      !/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/.test(origin)
    ) {
      throw new Error('Invalid project report')
    }
    const url = new URL(origin)
    if (
      url.origin !== origin ||
      url.hostname.endsWith('.') ||
      /(^|\.)(?:onorca|orca)\.dev$/.test(url.hostname) ||
      used.has(origin)
    ) {
      throw new Error('Unsafe project report origin')
    }
    used.add(origin)
  }
  if (
    Object.entries(origins).some(([key, value]) => key !== 'content' && value === origins.content)
  ) {
    throw new Error('Content must be isolated')
  }
  checkManifestBoundary(origins.content, used)
  if (
    !/^(?:[a-z][a-z0-9]*\.)+[a-z][a-z0-9]*$/.test(mobileId) ||
    /^(?:com\.stably(?:ai)?\.orca|dev\.orca)(?:\.|$)/.test(mobileId)
  ) {
    throw new Error('Use your own reverse DNS application ID')
  }
  return {
    kind: 'selfHosted',
    bundle: { payload, signature },
    projectReports,
    alternates,
    instanceId,
    issuer,
    origins,
    configKey,
    releaseKey,
    revision,
    mobileId,
    namespace: digest(JSON.stringify([instanceId, issuer, configKey])).slice(0, 16)
  }
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [, , dir, pin, mobileId] = process.argv
  if (!dir || !pin || !mobileId) {
    throw new Error('node client.mjs <public-dir> <config-key-fingerprint> <app.id>')
  }
  const file = fileURLToPath(
    new URL('../../../src/shared/private-cloud/deployment.json', import.meta.url)
  )
  const next = compileInstance(resolve(dir), pin, mobileId)
  const current = JSON.parse(readFileSync(file, 'utf8'))
  if (
    current.kind !== 'upstream' &&
    (current.namespace !== next.namespace ||
      next.revision < current.revision ||
      (current.revision === next.revision && current.bundle?.payload !== next.bundle.payload) ||
      next.mobileId !== current.mobileId ||
      next.releaseKey !== current.releaseKey)
  ) {
    throw new Error('Instance/identity change or rollback refused; use a clean, separate builder')
  }
  writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`, { flag: 'wx' })
  renameSync(`${file}.tmp`, file)
  console.log(`Pinned ${next.instanceId} revision ${next.revision} in this build checkout`)
}
