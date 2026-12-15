import { privateCloud, privateInstanceExpired } from './instance'
import { verifyPayload } from './signed-manifest'

export type PrivateAsset = { name: string; size: number; sha256: string; sha512: string }
export type PrivateRelease = {
  tag: string
  version: string
  publishedAt: number
  channel: 'stable' | 'rc' | 'hourly' | 'adhoc' | 'android' | 'ios' | 'resources'
  store?: string
  files: PrivateAsset[]
}
export type ReleaseFetch = (url: string, options: RequestInit) => Promise<Response>
const limit = 2 * 1024 * 1024
type Floor = { revision: number; signature: string }
let latest: Floor | undefined
let persist: ((next: Floor) => Promise<void>) | undefined
let pending = Promise.resolve()
const expiration = new WeakMap<
  PrivateRelease[],
  { until: number; signature: string; raw: string }
>()
function signedSnapshot(entries: PrivateRelease[]) {
  const bound = expiration.get(entries)
  if (!bound || bound.signature !== latest?.signature || bound.until <= Date.now()) {
    throw new Error('release_snapshot_superseded')
  }
  return bound
}
export function signedReleaseExpiration(entries: PrivateRelease[]) {
  return signedSnapshot(entries).until
}
export function signedReleaseIndex(entries: PrivateRelease[]): string {
  return signedSnapshot(entries).raw
}
export function registerReleaseFloor(save: (next: Floor) => Promise<void>) {
  persist = save
}
export function advanceReleaseFloor(raw: string | null, next: Floor) {
  if (raw === null) {
    return true
  }
  const saved: Floor = JSON.parse(raw)
  if (
    !Number.isSafeInteger(saved.revision) ||
    saved.revision < 1 ||
    !/^[-_A-Za-z0-9]{86}$/.test(saved.signature) ||
    saved.revision > next.revision ||
    (saved.revision === next.revision && saved.signature !== next.signature)
  ) {
    throw new Error('release_rollback')
  }
  return saved.revision !== next.revision
}
async function remember(next: Floor) {
  const write = pending.then(async () => {
    if (latest) {
      advanceReleaseFloor(JSON.stringify(latest), next)
    }
    await persist?.(next)
    latest = next
  })
  pending = write.catch(() => {})
  return write
}
export async function privateReleases(
  send: ReleaseFetch,
  signal: AbortSignal
): Promise<PrivateRelease[]> {
  const root = privateCloud
  if (!root || privateInstanceExpired()) {
    throw new Error('private_distribution_unavailable')
  }
  const url = `${root.origins.distribution}/v1/releases/index.json`
  const response = await send(url, {
    signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store'
  })
  if (
    !response.ok ||
    response.redirected ||
    (response.url && response.url !== url) ||
    Number(response.headers.get('content-length')) > limit
  ) {
    await response.body?.cancel()
    throw new Error('release_index_unavailable')
  }
  return readPrivateReleaseIndex(await response.text())
}
export async function readPrivateReleaseIndex(
  raw: string,
  cachedFloor?: string | null
): Promise<PrivateRelease[]> {
  const root = privateCloud
  if (!root || privateInstanceExpired()) {
    throw new Error('private_distribution_unavailable')
  }
  if (raw.length > limit) {
    throw new Error('release_index_oversized')
  }
  const envelope = JSON.parse(raw)
  const doc = verifyPayload(envelope, root.releaseKey, limit)
  if (
    doc.schema !== 1 ||
    doc.origin !== root.origins.distribution ||
    doc.mobileId !== root.mobileId ||
    doc.instanceId !== root.instanceId ||
    !Number.isSafeInteger(doc.revision) ||
    doc.revision < 1 ||
    !Number.isSafeInteger(doc.expiresAt) ||
    doc.expiresAt <= Date.now() ||
    !Array.isArray(doc.releases)
  ) {
    throw new Error('invalid_release_index')
  }
  if (
    latest &&
    (doc.revision < latest.revision ||
      (doc.revision === latest.revision && envelope.signature !== latest.signature))
  ) {
    throw new Error('release_rollback')
  }
  const entries: PrivateRelease[] = doc.releases
  const valid = (name: string) => /^[A-Za-z0-9][A-Za-z0-9._+-]{0,175}$/.test(name)
  for (const entry of entries) {
    if (
      !valid(entry.tag) ||
      !valid(entry.version) ||
      !Number.isSafeInteger(entry.publishedAt) ||
      !Array.isArray(entry.files) ||
      entry.files.some(
        (f) =>
          !valid(f.name) ||
          !Number.isSafeInteger(f.size) ||
          f.size <= 0 ||
          !/^[a-f0-9]{64}$/.test(f.sha256) ||
          !/^[A-Za-z0-9+/]{86}==$/.test(f.sha512)
      )
    ) {
      throw new Error('invalid_release_entry')
    }
  }
  const floor = { revision: doc.revision, signature: envelope.signature }
  if (cachedFloor !== undefined && advanceReleaseFloor(cachedFloor, floor)) {
    throw new Error('unconfirmed_cached_release')
  }
  await remember(floor)
  expiration.set(entries, { until: doc.expiresAt, signature: envelope.signature, raw })
  return entries.sort((a, b) => b.publishedAt - a.publishedAt)
}
export function privateReleaseUrl(tag: string, asset?: string) {
  if (
    !privateCloud ||
    privateInstanceExpired() ||
    ![tag, ...(asset ? [asset] : [])].every((name) =>
      /^[A-Za-z0-9][A-Za-z0-9._+-]{0,175}$/.test(name)
    )
  ) {
    throw new Error('invalid_release_target')
  }
  return `${privateCloud.origins.distribution}/releases/${encodeURIComponent(
    tag
  )}${asset ? `/${encodeURIComponent(asset)}` : ''}`
}
