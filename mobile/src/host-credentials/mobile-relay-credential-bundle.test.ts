import { expect, it, vi } from 'vitest'
import { writeHostDeviceToken } from './host-device-token-store'
import {
  readMobileRelayCredentialBundle,
  scrubMobileRelayBundleDeviceToken,
  writeMobileRelayCredentialBundle,
  writePairedMobileRelayCredentialBundle
} from './mobile-relay-credential-bundle'

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
vi.mock('./pairing-keychain', () => {
  const items = new Map<string, string>()
  return {
    readPairingKeychainItem: async (key: string) => items.get(key) ?? null,
    writePairingKeychainItem: async (key: string, value: string) => {
      items.set(key, value)
    }
  }
})

it('keeps the device-key marker across stale Relay confirmations without blocking fresh pairing', async () => {
  const hostId = 'phone-host'
  const snapshot = {
    v: 1 as const,
    hostId,
    deviceToken: 'original',
    current: { token: 'a'.repeat(43), hash: 'b'.repeat(43), version: 1, expiresAt: 100 }
  }
  await writeHostDeviceToken(hostId, snapshot.deviceToken)
  await writeMobileRelayCredentialBundle(snapshot)
  await writeHostDeviceToken(hostId, 'migrated:phone')
  await Promise.all([
    scrubMobileRelayBundleDeviceToken(hostId, 'migrated:phone', () => true),
    writePairedMobileRelayCredentialBundle({
      ...snapshot,
      current: { ...snapshot.current, expiresAt: 300 }
    })
  ])
  expect(await readMobileRelayCredentialBundle(hostId)).toMatchObject({
    deviceToken: 'migrated:phone',
    current: { expiresAt: 300 }
  })
  await writeMobileRelayCredentialBundle({ ...snapshot, deviceToken: 'replacement' })
  await writeHostDeviceToken(hostId, 'replacement')
  await expect(writePairedMobileRelayCredentialBundle(snapshot)).rejects.toThrow(
    'Relay pairing changed'
  )
  expect((await readMobileRelayCredentialBundle(hostId))?.deviceToken).toBe('replacement')
})
