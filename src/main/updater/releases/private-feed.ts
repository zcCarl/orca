import { createHash } from 'node:crypto'
import {
  privateReleaseUrl,
  privateReleases,
  type PrivateAsset
} from '../../../shared/private-cloud/releases'
import { getMainHttpClient } from '../../network/http-client'
import { readFetchResponseTextWithinLimit } from '../../../shared/network/fetch-response-body'
export function releaseIndex(signal: AbortSignal = AbortSignal.timeout(8000)) {
  return privateReleases((url, options) => getMainHttpClient().fetch(url, options), signal)
}
export async function requireAsset(url: string, signal: AbortSignal): Promise<PrivateAsset> {
  const items = await releaseIndex(signal)
  for (const item of items) {
    const file = item.files.find((f) => privateReleaseUrl(item.tag, f.name) === url)
    if (file) {
      return file
    }
  }
  throw new Error('unsigned_release_asset')
}
export async function readPrivateAsset(
  url: string,
  file: PrivateAsset,
  limit: number,
  signal: AbortSignal
) {
  if (file.size > limit) {
    throw new Error('asset_too_large')
  }
  const r = await getMainHttpClient().fetch(url, { signal, redirect: 'error', credentials: 'omit' })
  if (!r.ok || r.redirected || (r.url && r.url !== url)) {
    await r.body?.cancel()
    throw new Error('release_asset_unavailable')
  }
  const text = await readFetchResponseTextWithinLimit(r, limit)
  if (
    Buffer.byteLength(text) !== file.size ||
    createHash('sha256').update(text).digest('hex') !== file.sha256
  ) {
    throw new Error('release_asset_mismatch')
  }
  return text
}
export async function resourceText(name: string, limit: number, signal: AbortSignal) {
  const item = (await releaseIndex(signal)).find((r) => r.channel === 'resources')
  const file = item?.files.find((f) => f.name === name)
  if (!item || !file) {
    throw new Error('missing_release_resource')
  }
  return readPrivateAsset(privateReleaseUrl(item.tag, name), file, limit, signal)
}
