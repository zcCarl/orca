import { PrivateUpdateProvider } from './releases/private-update-provider'
import { privateOrigins } from '../../shared/private-cloud/instance'
import { WINDOWS_ARM64_UPDATE_CHANNEL } from '../../shared/updater/release-channel'
import { isWindowsArm64 } from '../windows-arm64'

type GenericUpdateFeedOptions =
  | { provider: 'custom'; tag: string; updateProvider: typeof PrivateUpdateProvider }
  | {
      provider: 'generic'
      url: string
      channel?: string
      useMultipleRangeRequest: false
    }

export function getDefaultUpdateFeedOptions(): GenericUpdateFeedOptions {
  return getGenericUpdateFeedOptions(
    privateOrigins
      ? `${privateOrigins.distribution}/releases/stable`
      : 'https://github.com/stablyai/orca/releases/latest/download'
  )
}

/** electron-updater reads `latest.yml` on every Windows arch; native ARM64 must read its own manifest. */
export function getGenericUpdateFeedOptions(url: string): GenericUpdateFeedOptions {
  if (privateOrigins) {
    const prefix = `${privateOrigins.distribution}/releases/`
    if (
      !url.startsWith(prefix) ||
      !/^(?:stable|v[0-9][a-zA-Z0-9.+_-]*)\/?$/.test(url.slice(prefix.length))
    ) {
      throw new Error('invalid_private_feed')
    }
    return {
      provider: 'custom',
      tag: url.slice(prefix.length).replace(/\/$/, ''),
      updateProvider: PrivateUpdateProvider
    }
  }
  return {
    provider: 'generic',
    url,
    // GitHub's release CDN rejects multipart ranges with 501, forcing a full download instead of a differential one.
    useMultipleRangeRequest: false,
    ...(isWindowsArm64() && { channel: WINDOWS_ARM64_UPDATE_CHANNEL })
  }
}
