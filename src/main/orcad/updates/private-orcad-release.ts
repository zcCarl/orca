import { isValidAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import {
  privateReleaseUrl,
  privateReleases,
  signedReleaseExpiration
} from '../../../shared/private-cloud/releases'
import { getVersionChannel, isReleaseChannel } from '../../../shared/updater/release-channel'
import type { OrcadReleaseResolution, OrcadReleaseTarget } from './orcad-release-source'

type Options = { targetTag?: string; signal?: AbortSignal; fetcher?: typeof fetch }

async function findServer(name: string, options: Options) {
  const timeout = AbortSignal.timeout(15000)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const entries = await privateReleases(options.fetcher ?? fetch, signal)
  const tag = options.targetTag?.trim()
  const item = entries.find(
    (entry) =>
      isReleaseChannel(entry.channel) &&
      (tag ? entry.tag === tag || entry.version === tag : entry.channel === 'stable')
  )
  if (!item) {
    return null
  }
  if (
    item.tag !== `v${item.version}` ||
    !isValidAppVersion(item.version) ||
    getVersionChannel(item.version) !== item.channel ||
    !/^orca-server-linux-(?:x64|arm64)\.tar\.gz$/.test(name)
  ) {
    throw new Error('invalid_private_server_release')
  }
  const asset = item.files.find((file) => file.name === name)
  if (!asset) {
    return { available: false as const }
  }
  return {
    available: true as const,
    release: {
      tag: item.tag,
      version: item.version,
      assetName: name,
      tarballUrl: privateReleaseUrl(item.tag, name),
      expectedSha256: asset.sha256
    },
    entries,
    asset
  }
}

export async function resolvePrivateOrcad(
  name: string,
  options: Options
): Promise<OrcadReleaseResolution> {
  const found = await findServer(name, options)
  if (!found?.available) {
    return { available: false, reason: found ? 'asset-missing' : 'not-published' }
  }
  return { available: true, release: found.release }
}

export async function fetchPrivateOrcad(
  release: OrcadReleaseTarget,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch
) {
  const found = await findServer(release.assetName, { targetTag: release.tag, signal, fetcher })
  if (
    !found?.available ||
    found.release.version !== release.version ||
    found.release.tag !== release.tag ||
    found.release.tarballUrl !== release.tarballUrl ||
    found.release.expectedSha256 !== release.expectedSha256
  ) {
    throw new Error('private_server_release_changed')
  }
  const deadline = signedReleaseExpiration(found.entries)
  const timer = AbortSignal.timeout(Math.max(0, Math.min(600000, deadline - Date.now())))
  const response = await fetcher(found.release.tarballUrl, {
    signal: AbortSignal.any([signal, timer]),
    credentials: 'omit',
    redirect: 'error'
  })
  const length = response.headers.get('content-length')
  if (
    response.status !== 200 ||
    response.redirected ||
    (response.url && response.url !== found.release.tarballUrl) ||
    (length !== null && Number(length) !== found.asset.size)
  ) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error('private_server_archive_unavailable')
  }
  return { response }
}
