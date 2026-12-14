import type { AppUpdater, UpdateInfo } from 'electron-updater'
import { Provider, type ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider'
import { parse } from 'yaml'
import { privateInstanceExpired } from '../../../shared/private-cloud/instance'
import {
  privateReleaseUrl,
  signedReleaseExpiration,
  type PrivateRelease
} from '../../../shared/private-cloud/releases'
import { PrivateBlockmaps } from './private-blockmaps'
import { readPrivateAsset, releaseIndex } from './private-feed'
import { WINDOWS_ARM64_UPDATE_CHANNEL } from '../../../shared/updater/release-channel'
import { isWindowsArm64 } from '../../windows-arm64'

const downloads = new Map<string, number>()
export function allowedInstallerRequest(url: string) {
  return !privateInstanceExpired() && (downloads.get(url) ?? 0) > Date.now()
}

// electron-updater must consume the verified manifest itself, never fetch a mutable second copy.
export class PrivateUpdateProvider extends Provider<UpdateInfo> {
  private readonly tag: string
  private readonly manifest: string
  private readonly maps = new PrivateBlockmaps()
  private readonly plans = new WeakMap<
    UpdateInfo,
    { files: UpdateInfo['files']; release: PrivateRelease; releases: PrivateRelease[] }
  >()
  private readonly linuxUpdater?: Pick<AppUpdater, 'allowDowngrade' | 'disableDifferentialDownload'>
  constructor(options: { tag: string }, updater: AppUpdater, runtime: ProviderRuntimeOptions) {
    super({ ...runtime, isUseMultipleRangeRequest: false })
    this.tag = options.tag
    if (runtime.platform === 'linux') {
      this.linuxUpdater = updater
    }
    this.manifest = isWindowsArm64(runtime.platform)
      ? `${WINDOWS_ARM64_UPDATE_CHANNEL}.yml`
      : `${this.getDefaultChannelName()}.yml`
  }
  async getLatestVersion(): Promise<UpdateInfo> {
    const signal = AbortSignal.timeout(15000)
    const releases = await releaseIndex(signal)
    const release = releases.find((item) =>
      this.tag === 'stable' ? item.channel === 'stable' : item.tag === this.tag
    )
    const asset = release?.files.find((f) => f.name === this.manifest)
    if (!release || !asset || !['stable', 'rc', 'hourly', 'adhoc'].includes(release.channel)) {
      throw new Error('missing_signed_manifest')
    }
    const url = privateReleaseUrl(release.tag, asset.name)
    const raw = await readPrivateAsset(url, asset, 1024 * 1024, signal)
    const data = parse(raw, { maxAliasCount: 0 })
    if (
      data?.version !== release.version ||
      data.packages ||
      !Array.isArray(data.files) ||
      !data.files.length
    ) {
      throw new Error('invalid_update_manifest')
    }
    const files = Object.freeze(
      data.files.map((entry: Record<string, unknown>) => {
        const file = release.files.find((f) => f.name === entry.url)
        if (
          !file ||
          entry.sha512 !== file.sha512 ||
          (entry.size !== undefined && entry.size !== file.size)
        ) {
          throw new Error('unsigned_installer')
        }
        const metadata = { url: file.name, sha512: file.sha512, size: file.size }
        if (/\.appimage$/i.test(file.name) && entry.blockMapSize !== undefined) {
          const length = entry.blockMapSize
          if (
            typeof length !== 'number' ||
            !Number.isSafeInteger(length) ||
            length <= 0 ||
            length > 8 * 1024 ** 2 ||
            length + 4 >= file.size
          ) {
            throw new Error('invalid_appimage_blockmap_size')
          }
          return Object.freeze({ ...metadata, blockMapSize: length })
        }
        return Object.freeze(metadata)
      })
    )
    const info: UpdateInfo = { ...data, files, path: files[0].url, sha512: files[0].sha512 }
    signedReleaseExpiration(releases)
    if (this.linuxUpdater && !this.linuxUpdater.allowDowngrade) {
      const images = info.files.filter((file) => /\.appimage$/i.test(file.url))
      this.linuxUpdater.disableDifferentialDownload =
        !images.length || images.some((file) => !file.blockMapSize)
    }
    this.plans.set(info, { files, release, releases })
    return info
  }
  override getBlockMapFiles(url: URL, oldVersion: string, newVersion: string) {
    return this.maps.resolve(this.executor, url, oldVersion, newVersion)
  }
  resolveFiles(data: UpdateInfo) {
    const plan = this.plans.get(data)
    if (!plan || privateInstanceExpired()) {
      throw new Error('unverified_update_plan')
    }
    const expires = signedReleaseExpiration(plan.releases)
    for (const [key, until] of downloads) {
      if (until <= Date.now()) {
        downloads.delete(key)
      }
    }
    return plan.files.map((info) => {
      const url = new URL(privateReleaseUrl(plan.release.tag, info.url))
      this.maps.remember(url, { release: plan.release, releases: plan.releases, name: info.url })
      downloads.set(url.href, expires)
      return { url, info }
    })
  }
}
