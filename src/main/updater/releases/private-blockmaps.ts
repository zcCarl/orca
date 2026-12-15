import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider'
import { readFetchResponseBytesWithinLimit } from '../../../shared/network/fetch-response-body'
import { privateInstanceExpired } from '../../../shared/private-cloud/instance'
import {
  privateReleaseUrl,
  signedReleaseExpiration,
  type PrivateAsset,
  type PrivateRelease
} from '../../../shared/private-cloud/releases'
import { getMainHttpClient } from '../../network/http-client'

type Executor = ProviderRuntimeOptions['executor']
type Plan = { releases: PrivateRelease[]; release: PrivateRelease; name: string }
type Sidecar = { href: string; asset: PrivateAsset; size: number; releases: PrivateRelease[] }
const pending = new WeakMap<URL, Sidecar>()
const installed = new WeakSet<Executor>()
const decompress = promisify(gunzip)
const maxBytes = 8 * 1024 * 1024

function assertCurrent(url: URL, sidecar: Sidecar) {
  if (privateInstanceExpired() || url.href !== sidecar.href) {
    throw new Error('invalid_blockmap_request')
  }
  signedReleaseExpiration(sidecar.releases)
}

async function verifiedBytes(url: URL, item: Sidecar, signal: AbortSignal) {
  assertCurrent(url, item)
  const result = await getMainHttpClient().fetch(item.href, {
    signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store'
  })
  if (result.status !== 200 || result.redirected || (result.url && result.url !== item.href)) {
    await result.body?.cancel()
    throw new Error('blockmap_unavailable')
  }
  const bytes = Buffer.from(await readFetchResponseBytesWithinLimit(result, item.asset.size))
  if (
    bytes.length !== item.asset.size ||
    createHash('sha256').update(bytes).digest('hex') !== item.asset.sha256 ||
    createHash('sha512').update(bytes).digest('base64') !== item.asset.sha512
  ) {
    throw new Error('blockmap_digest_mismatch')
  }
  const raw = await decompress(bytes, { maxOutputLength: 32 * 1024 * 1024 })
  const map = JSON.parse(raw.toString('utf8'))
  if (!Array.isArray(map?.files) || !map.files.length) {
    throw new Error('invalid_blockmap')
  }
  let end = 0
  for (const file of map.files) {
    if (
      file?.offset !== end ||
      !Array.isArray(file.sizes) ||
      !file.sizes.length ||
      !Array.isArray(file.checksums) ||
      file.checksums.length !== file.sizes.length
    ) {
      throw new Error('invalid_blockmap')
    }
    for (const [index, length] of file.sizes.entries()) {
      if (
        !Number.isSafeInteger(length) ||
        length <= 0 ||
        typeof file.checksums[index] !== 'string' ||
        !file.checksums[index] ||
        end + length > item.size
      ) {
        throw new Error('invalid_blockmap')
      }
      end += length
    }
  }
  if (end !== item.size) {
    throw new Error('blockmap_size_mismatch')
  }
  signal.throwIfAborted()
  assertCurrent(url, item)
  return bytes
}

// The updater passes the provider's URL objects directly to its shared buffer downloader.
function installReader(executor: Executor) {
  if (installed.has(executor)) {
    return
  }
  const original = executor.downloadToBuffer.bind(executor)
  executor.downloadToBuffer = async (url, options) => {
    const item = pending.get(url)
    if (!item) {
      if (url.pathname.endsWith('.blockmap')) {
        throw new Error('unverified_blockmap')
      }
      return original(url, options)
    }
    pending.delete(url)
    const controller = new AbortController()
    const cancel = () => controller.abort()
    const token = options.cancellationToken
    if (token?.cancelled) {
      cancel()
    }
    token?.once('cancel', cancel)
    try {
      return await verifiedBytes(
        url,
        item,
        AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
      )
    } finally {
      token?.removeListener('cancel', cancel)
    }
  }
  installed.add(executor)
}

export class PrivateBlockmaps {
  private readonly plans = new WeakMap<URL, Plan>()
  remember(url: URL, plan: Plan) {
    this.plans.set(url, plan)
  }
  resolve(executor: Executor, url: URL, oldVersion: string, newVersion: string): URL[] {
    const plan = this.plans.get(url)
    if (
      !plan ||
      privateInstanceExpired() ||
      plan.release.version !== newVersion ||
      privateReleaseUrl(plan.release.tag, plan.name) !== url.href ||
      !/\.(?:exe|zip)$/i.test(plan.name)
    ) {
      throw new Error('unverified_blockmap_plan')
    }
    const { releases, release, name } = plan
    signedReleaseExpiration(releases)
    const old = releases.find((r) => r.version === oldVersion && r.channel === release.channel)
    if (!old || old === release) {
      throw new Error('missing_blockmap_base')
    }
    const locate = (entry: PrivateRelease, filename: string) => {
      const file = entry.files.find((f) => f.name === filename)
      const asset = entry.files.find((f) => f.name === `${filename}.blockmap`)
      if (!file || !asset || asset.size > maxBytes) {
        throw new Error('missing_signed_blockmap')
      }
      const href = privateReleaseUrl(entry.tag, asset.name)
      const target = new URL(href)
      pending.set(target, { href, asset, size: file.size, releases })
      return target
    }
    const pair = [locate(old, name.replaceAll(newVersion, oldVersion)), locate(release, name)]
    installReader(executor)
    return pair
  }
}
