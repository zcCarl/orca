import nacl from 'tweetnacl'
import type { PrivateDeployment, PrivateOrigin } from './instance'

export type InstanceBundle = { payload: string; signature: string }
const MAX_CONFIG = 32768
const slots: PrivateOrigin[] = [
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
]
const rotating: PrivateOrigin[] = ['relay', 'push', 'connector']

function checkOrigin(value: string) {
  if (typeof value !== 'string' || !/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/.test(value)) {
    throw new Error('invalid_private_origin')
  }
  const url = new URL(value)
  if (
    url.origin !== value ||
    url.hostname.endsWith('.') ||
    /(^|\.)(?:onorca|orca)\.dev$/.test(url.hostname)
  ) {
    throw new Error('invalid_private_origin')
  }
}

function checkPinnedOrigins(root: PrivateDeployment, manifest: PrivateDeployment) {
  const used = new Set<string>()
  for (const key of slots) {
    const value = root.origins[key]
    checkOrigin(value)
    if (value !== manifest.origins[key]) {
      throw new Error('untrusted_service_origin')
    }
    used.add(value)
  }
  if (root.origins.console !== root.issuer || root.origins.support !== root.issuer) {
    throw new Error('invalid_private_origin')
  }
  const pinned = root.alternates ?? {}
  const signed = manifest.alternates ?? {}
  if (Object.keys(pinned).length !== Object.keys(signed).length) {
    throw new Error('untrusted_alternates')
  }
  for (const [key, values] of Object.entries(pinned)) {
    const slot = rotating.find((name) => name === key)
    if (!slot || values.length > 16 || JSON.stringify(values) !== JSON.stringify(signed[slot])) {
      throw new Error('untrusted_alternates')
    }
    for (const value of values) {
      checkOrigin(value)
      if (used.has(value)) {
        throw new Error('duplicate_service_origin')
      }
      used.add(value)
    }
    Object.freeze(values)
  }
  Object.freeze(pinned)
}

function pinnedReports(root: PrivateDeployment, signed: unknown): Readonly<Record<string, string>> {
  const entries = signed === undefined ? {} : signed
  if (
    !entries ||
    typeof entries !== 'object' ||
    Array.isArray(entries) ||
    Object.keys(entries).length > 32 ||
    JSON.stringify(entries) !== JSON.stringify(root.projectReports ?? {})
  ) {
    throw new Error('untrusted_project_reports')
  }
  const reserved = new Set([
    ...Object.values(root.origins),
    ...Object.values(root.alternates ?? {}).flat()
  ])
  for (const [service, origin] of Object.entries(root.projectReports ?? {})) {
    checkOrigin(origin)
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(service) || reserved.has(origin)) {
      throw new Error('untrusted_project_reports')
    }
    reserved.add(origin)
  }
  return Object.freeze(root.projectReports ?? {})
}

function decode(text: string, max = MAX_CONFIG) {
  if (typeof text !== 'string' || text.length > max || !/^[a-zA-Z0-9_-]+$/.test(text)) {
    throw new Error('invalid_encoding')
  }
  const decoded = atob(
    text
      .replaceAll('-', '+')
      .replaceAll('_', '/')
      .padEnd(Math.ceil(text.length / 4) * 4, '=')
  )
  return Uint8Array.from(decoded, (char) => char.charCodeAt(0))
}
export function verifyPayload(bundle: InstanceBundle, publicKey: string, max = MAX_CONFIG) {
  const key = publicKey
    .trim()
    .match(
      /^-----BEGIN PUBLIC KEY-----\s+MCowBQYDK2VwAyEA([a-zA-Z0-9+/]{43})=\s+-----END PUBLIC KEY-----$/
    )?.[1]
  if (!key) {
    throw new Error('invalid_verification_key')
  }
  const data = decode(bundle.payload, max)
  if (
    !nacl.sign.detached.verify(
      data,
      decode(bundle.signature),
      decode(key.replaceAll('+', '-').replaceAll('/', '_'))
    )
  ) {
    throw new Error('invalid_signature')
  }
  return JSON.parse(new TextDecoder().decode(data))
}
export function signedRevision(
  bundle: InstanceBundle,
  root: PrivateDeployment,
  current: PrivateDeployment
) {
  const doc = verifyPayload(bundle, root.configKey)
  if (
    doc.schema !== 1 ||
    doc.issuer !== root.issuer ||
    doc.instanceId !== root.instanceId ||
    doc.releaseKey !== root.releaseKey ||
    !Number.isSafeInteger(doc.revision) ||
    doc.revision < current.revision
  ) {
    throw new Error('untrusted_instance_revision')
  }
  if (doc.revision === current.revision && bundle.payload !== current.bundle.payload) {
    throw new Error('conflicting_revision')
  }
  if (bundle === root.bundle) {
    checkPinnedOrigins(root, doc)
  }
  const origins: Record<PrivateOrigin, string> = { ...root.origins }
  for (const key of slots) {
    const value = doc.origins[key]
    if (
      value !== root.origins[key] &&
      (!rotating.includes(key) || !root.alternates?.[key]?.includes(value))
    ) {
      throw new Error('untrusted_service_origin')
    }
    origins[key] = value
  }
  if (
    new Set([
      origins.auth,
      origins.share,
      origins.relay,
      origins.connector,
      origins.push,
      origins.distribution,
      origins.projectOidc,
      origins.content
    ]).size !== 8
  ) {
    throw new Error('duplicate_service_origin')
  }
  const expiresAt: unknown = doc.expiresAt
  if (
    expiresAt !== undefined &&
    (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt))
  ) {
    throw new Error('expired_instance_update')
  }
  return Object.freeze({
    ...root,
    projectReports: pinnedReports(root, doc.projectReports),
    expiresAt,
    bundle: Object.freeze({ payload: bundle.payload, signature: bundle.signature }),
    origins: Object.freeze(origins),
    revision: doc.revision
  })
}
export function expired(instance: PrivateDeployment) {
  return instance.expiresAt !== undefined && instance.expiresAt <= Date.now()
}
export function verifyInstance(
  bundle: InstanceBundle,
  root: PrivateDeployment,
  current: PrivateDeployment
) {
  const next = signedRevision(bundle, root, current)
  if (expired(next)) {
    throw new Error('expired_instance_update')
  }
  return next
}
export function parseEnvelope(raw: string): InstanceBundle {
  if (raw.length > MAX_CONFIG) {
    throw new Error('oversize_configuration')
  }
  const data = JSON.parse(raw)
  if (typeof data?.payload !== 'string' || typeof data.signature !== 'string') {
    throw new Error('invalid_envelope')
  }
  return { payload: data.payload, signature: data.signature }
}
export async function fetchManifest(root: PrivateDeployment, send: typeof fetch = fetch) {
  const url = `${root.issuer}/.well-known/orca-instance.json`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6000)
  try {
    const response = await send(url, {
      redirect: 'error',
      credentials: 'omit',
      signal: controller.signal
    })
    if (
      !response.ok ||
      response.redirected ||
      (response.url && response.url !== url) ||
      Number(response.headers.get('content-length')) > MAX_CONFIG
    ) {
      throw new Error('manifest_unavailable')
    }
    return parseEnvelope(await response.text())
  } finally {
    clearTimeout(timer)
  }
}
