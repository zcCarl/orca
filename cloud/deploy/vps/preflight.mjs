import { checkContentBoundary } from './site-boundary.mjs'
import { createHash, createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { compileInstance } from './client.mjs'

function requirePath(path, directory = false) {
  const stat = statSync(path, { throwIfNoEntry: false })
  if (directory ? !stat?.isDirectory() : !stat?.isFile()) {
    throw new Error(`Missing ${path}`)
  }
}

function certificate(dir, name, now) {
  const cert = new X509Certificate(readFileSync(join(dir, name)))
  if (cert.validFromDate.getTime() > now || cert.validToDate.getTime() <= now) {
    throw new Error(`Certificate outside validity period: ${name}`)
  }
  return cert
}

function checkTrust(dir, roles, now) {
  const ca = certificate(dir, 'api/ca.pem', now)
  if (!ca.ca || !ca.verify(ca.publicKey)) {
    throw new Error('Invalid internal CA')
  }
  let earliest = ca.validToDate.getTime()
  for (const role of roles) {
    const trusted = certificate(dir, `${role}/ca.pem`, now)
    const leaf = certificate(dir, `${role}/${role}.pem`, now)
    const key = createPrivateKey(readFileSync(join(dir, role, `${role}.key`)))
    if (
      trusted.fingerprint256 !== ca.fingerprint256 ||
      leaf.ca ||
      !leaf.checkIssued(ca) ||
      !leaf.verify(ca.publicKey) ||
      !leaf.checkHost(role, { subject: 'never', wildcards: false }) ||
      !leaf.checkPrivateKey(key) ||
      !leaf.keyUsage?.includes('1.3.6.1.5.5.7.3.2') ||
      (role !== 'operator' && !leaf.keyUsage.includes('1.3.6.1.5.5.7.3.1'))
    ) {
      throw new Error(`Invalid internal certificate or key for ${role}`)
    }
    earliest = Math.min(earliest, leaf.validToDate.getTime())
  }
  return new Date(earliest).toISOString()
}

function checkInstance(dir, env) {
  checkContentBoundary(env.PRIVATE_DOMAIN, env.CONTENT_DOMAIN)
  const api = join(dir, 'api')
  const pin = createHash('sha256')
    .update(readFileSync(join(api, 'config.pub'), 'utf8').trim())
    .digest('hex')
  const instance = compileInstance(api, pin, 'net.example.preflight')
  if (`orca-${instance.instanceId}` !== env.COMPOSE_PROJECT_NAME) {
    throw new Error('Signed instance does not match Compose project')
  }
  const hosts = {
    auth: 'cloud',
    connector: 'connect',
    share: 'share',
    relay: 'relay',
    push: 'push',
    projectOidc: 'oidc',
    distribution: 'dist'
  }
  for (const [slot, host] of Object.entries(hosts)) {
    if (instance.origins[slot] !== `https://${host}.${env.PRIVATE_DOMAIN}`)
      throw new Error(`Signed ${slot} origin does not match PRIVATE_DOMAIN`)
  }
  if (instance.origins.content !== `https://${env.CONTENT_DOMAIN}`)
    throw new Error('Signed content origin does not match CONTENT_DOMAIN')
  const keys = ['auth', 'project'].map((name) => {
    const key = createPrivateKey(readFileSync(join(api, `${name}.key`)))
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw new Error(`Expected a P-256 ${name} key`)
    }
    return createPublicKey(key)
  })
  if (keys[0].equals(keys[1])) {
    throw new Error('Separate signing keys required for login and project identity')
  }
  const encryption = readFileSync(join(api, 'encryption.key'), 'utf8').trim()
  const bytes = Buffer.from(encryption, 'base64url')
  if (bytes.length !== 32 || bytes.toString('base64url') !== encryption) {
    throw new Error('Invalid API encryption key')
  }
  return { pin, revision: instance.revision }
}

export function preflight(dir, env, deployment, now = Date.now()) {
  for (const path of ['objects', 'catalogs', 'releases']) {
    requirePath(join(dir, path), true)
  }
  requirePath(join(dir, 'worker.env'))
  const roles = ['api', 'relay', 'operator']
  if (env.PRIVATE_PUSH_ENABLED === 'true') {
    roles.push('push')
    requirePath(join(dir, 'push.env'))
  }
  for (const path of [
    'compose.yaml',
    'Caddyfile',
    'roles.sql',
    'operator.mjs',
    'monitor.mjs',
    'catalog.mjs',
    '../../apps/private-console/dist/index.html',
    '../../apps/private-api/bundled/codec.cjs'
  ]) {
    requirePath(join(deployment, path))
  }
  if (process.platform !== 'win32' && !(statSync(join(deployment, 'roles.sql')).mode & 0o004)) {
    throw new Error(
      'PostgreSQL must read the mounted roles.sql. Run chmod 0644 roles.sql in the private release directory.'
    )
  }
  return { ...checkInstance(dir, env), firstCertificateExpiry: checkTrust(dir, roles, now) }
}
