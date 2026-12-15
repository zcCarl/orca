import { loadDistribution } from './distribution.js'
import { providers as connectors } from './connector/platforms.js'
import { preserveLegacyPosts } from './connector/platform-store.js'
import { pushControl } from './push.js'
import { createHash, createPrivateKey, createPublicKey, verify } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openCloudDatabase, openCloudNotifications } from '@orca-cloud/cloud-database'
import { createTransport } from 'nodemailer'
import { z } from 'zod'
import { digest, locked, one, type Service } from './core.js'
import { providers } from './sso.js'
import { schema } from './schema.js'

export function signingKeys(pem: string) {
  const privateKey = createPrivateKey(pem)
  const key = createPublicKey(privateKey).export({ format: 'jwk' })
  if (key.kty !== 'EC' || key.crv !== 'P-256') throw new Error('invalid_auth_key')
  const kid = digest(JSON.stringify(key)).slice(0, 16)
  return { privateKey, kid, jwks: { keys: [{ ...key, kid, use: 'sig', alg: 'ES256' }] } }
}
export async function openService(
  dir: string,
  databaseUrl = process.env.DATABASE_URL
): Promise<Service> {
  const read = (name: string) => readFileSync(join(dir, name), 'utf8').trim()
  const manifest = read('instance.json')
  const bundle = z
    .object({ payload: z.string(), signature: z.string() })
    .parse(JSON.parse(manifest))
  const raw = Buffer.from(bundle.payload, 'base64url')
  if (!verify(null, raw, read('config.pub'), Buffer.from(bundle.signature, 'base64url')))
    throw new Error('invalid_manifest')
  const { instanceId: instance, issuer } = z
    .object({
      schema: z.literal(1),
      instanceId: z.string().regex(/^[\w-]{1,64}$/),
      issuer: z.url({ protocol: /^https$/ })
    })
    .parse(JSON.parse(raw.toString()))
  if (new URL(issuer).origin !== issuer) throw new Error('invalid_issuer')
  const { origins } = z
    .object({ origins: z.record(z.string(), z.url({ protocol: /^https$/ })) })
    .parse(JSON.parse(raw.toString()))
  if (
    origins.auth !== issuer ||
    new Set(
      ['auth', 'share', 'connector', 'content', 'distribution', 'projectOidc', 'push', 'relay'].map(
        (k) => origins[k]
      )
    ).size !== 8
  )
    throw new Error('invalid_origins')
  const apps = connectors(join(dir, 'connectors.json'))
  const oidc = providers(join(dir, 'sso.json'))
  const namespace = createHash('sha256')
    .update(JSON.stringify([instance, issuer, read('config.pub')]))
    .digest('hex')
    .slice(0, 16)
  const storage = process.env.PRIVATE_OBJECTS ?? join(dir, 'objects')
  const encryption = Buffer.from(read('encryption.key'), 'base64url')
  if (encryption.length !== 32) throw new Error('invalid_encryption_key')
  const keys = signingKeys(read('auth.key'))
  const projectKeys = existsSync(join(dir, 'project.key'))
    ? signingKeys(read('project.key'))
    : undefined
  if (keys.kid === projectKeys?.kid) throw new Error('project_signer_must_be_independent')
  const smtp = process.env.SMTP_URL
    ? createTransport(process.env.SMTP_URL, { disableFileAccess: true, disableUrlAccess: true })
    : null
  const db = await openCloudDatabase({
    service: 'private',
    databaseUrl,
    dataDir: dir,
    schemaStatements: schema,
    applicationName: 'orca-private'
  })
  try {
    await locked(db, async (tx) => {
      const expected = digest(JSON.stringify([instance, issuer, digest(encryption)]))
      await tx.query(
        'INSERT INTO instance_config(slot,identity) VALUES(1,?) ON CONFLICT(slot) DO NOTHING',
        [expected]
      )
      if (
        (await one(tx, 'SELECT identity FROM instance_config WHERE slot=1'))?.identity !== expected
      )
        throw new Error('instance_mismatch')
      await preserveLegacyPosts(tx)
    })
  } catch (error) {
    await db.close()
    throw error
  }
  const service: Service = {
    projectKeys,
    providers: apps,
    connectRequest: fetch,
    notifications: openCloudNotifications({ databaseUrl }),
    issuer,
    instance,
    namespace,
    storage,
    manifest,
    keys,
    encryption,
    db,
    oidc,
    origins,
    pushControl: process.env.PRIVATE_PUSH_ENABLED === 'true' ? pushControl(dir) : undefined,
    async deliver(to, subject, text) {
      if (!smtp || !process.env.SMTP_FROM) throw new Error('smtp_unconfigured')
      await smtp.sendMail({
        from: process.env.SMTP_FROM,
        to,
        subject,
        text,
        disableFileAccess: true,
        disableUrlAccess: true
      })
    }
  }
  return service
}
export async function startDistribution(service: Service, directory: string) {
  service.distributionState = 'loading'
  try {
    const raw = Buffer.from(JSON.parse(service.manifest).payload, 'base64url')
    const { releaseKey } = z.object({ releaseKey: z.string() }).parse(JSON.parse(raw.toString()))
    service.distribution = await loadDistribution(service, directory, releaseKey)
    service.distributionState = service.distribution ? 'ready' : 'unconfigured'
  } catch {
    service.distribution = undefined
    service.distributionState = 'invalid'
    console.error('private_distribution_disabled: check the signed release volume')
  }
}
