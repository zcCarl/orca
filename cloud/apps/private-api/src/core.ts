import {
  createHash,
  randomBytes,
  createHmac,
  timingSafeEqual,
  argon2,
  createCipheriv,
  createDecipheriv
} from 'node:crypto'
import { z } from 'zod'
import type { CloudDatabase as DB, SqlRow } from '@orca-cloud/cloud-database'
import type { Hono } from 'hono'
import type { KeyObject } from 'node:crypto'

export type { DB, SqlRow }
export type Service = {
  providers: import('./connector/platforms.js').Providers
  connectRequest: typeof fetch
  notifications: import('@orca-cloud/cloud-database').CloudNotifications
  db: DB
  issuer: string
  namespace: string
  storage: string
  instance: string
  distributionState?: 'loading' | 'invalid' | 'ready' | 'unconfigured'
  distribution?: Awaited<ReturnType<typeof import('./distribution.js').loadDistribution>>
  projectKeys?: Service['keys']
  keys: { privateKey: KeyObject; kid: string; jwks: object }
  encryption: Buffer
  manifest: string
  deliver: (to: string, subject: string, text: string) => Promise<void>
  pushControl?: (body?: object) => Promise<object>
  oidc: import('./sso.js').Provider[]
  origins: Record<string, string>
}
export type App = Hono
export class Rejection extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 429 | 503,
    reason: string
  ) {
    super(reason)
  }
}
export function requireThat(
  value: unknown,
  status: Rejection['status'],
  reason: string
): asserts value {
  if (!value) throw new Rejection(status, reason)
}
export const id = () => randomBytes(24).toString('base64url')
export const digest = (text: string | Buffer) =>
  createHash('sha256').update(text).digest('base64url')
export const minute = 60_000
export const day = 1440 * minute
export const text = z.string().min(1).max(256)
export const email = z.email().max(254).toLowerCase()
export const role = z.enum(['owner', 'admin', 'member'])
export const password = z.string().min(12).max(256)
export const one = async (db: DB, sql: string, ...params: unknown[]) =>
  (await db.query(sql, params))[0]
export async function audit(db: DB, actor: unknown, action: string, subject: unknown) {
  await db.query('INSERT INTO audit(actor,action,subject,at_ms) VALUES(?,?,?,?)', [
    actor,
    action,
    subject,
    Date.now()
  ])
}
export async function locked<T>(db: DB, operation: (tx: DB) => Promise<T>) {
  return db.transaction(async (tx) => {
    // Membership, grant and session changes must serialize with each other, not just with the same route.
    await tx.lockQuotaScope('private:identity')
    return operation(tx)
  })
}
export async function hashPassword(value: string, salt = id()) {
  const key = await new Promise<Buffer>((resolve, reject) =>
    argon2(
      'argon2id',
      {
        message: value,
        nonce: salt,
        parallelism: 1,
        tagLength: 32,
        memory: 65536,
        passes: 3
      },
      (err, result) => (err ? reject(err) : resolve(result))
    )
  )
  return `${salt}:${key.toString('base64url')}`
}
export function equal(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
export function seal(s: Service, context: string, value: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', s.encryption, iv)
  cipher.setAAD(Buffer.from(context))
  return Buffer.concat([
    iv,
    cipher.update(value, 'utf8'),
    cipher.final(),
    cipher.getAuthTag()
  ]).toString('base64url')
}
export function open(s: Service, context: string, value: unknown) {
  const b = Buffer.from(String(value), 'base64url')
  const d = createDecipheriv('aes-256-gcm', s.encryption, b.subarray(0, 12))
  d.setAAD(Buffer.from(context))
  d.setAuthTag(b.subarray(-16))
  return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString('utf8')
}
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function totpSecret() {
  return Array.from(randomBytes(32), (b) => alphabet[b & 31]).join('')
}
export function otp(key: string, step: number) {
  const bits = [...key].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('')
  const raw = Buffer.from(bits.match(/.{8}/g)!.map((part) => parseInt(part, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = createHmac('sha1', raw).update(counter).digest()
  return String((mac.readUInt32BE(mac[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}
export function checkOtp(key: string, provided: string | undefined, last: number) {
  const now = Math.floor(Date.now() / 30000)
  const step = [now - 1, now, now + 1].find(
    (step) => step > last && equal(otp(key, step), provided ?? '')
  )
  requireThat(step, 403, 'invalid_mfa')
  return step
}
