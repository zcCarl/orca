import { readFile } from 'node:fs/promises'
import { normalizeProfileIndex } from './profile-index-schema'

// Project requests must not inherit the general index repair fallback to the first profile.
export async function readSelectedProfileIndex(path: string) {
  try {
    const raw: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!raw || typeof raw !== 'object' || !('activeProfileId' in raw)) {
      return null
    }
    const index = normalizeProfileIndex(raw)
    return index?.activeProfileId === raw.activeProfileId ? index : null
  } catch {
    return null
  }
}
