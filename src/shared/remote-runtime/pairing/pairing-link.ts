import { applicationScheme } from '../../private-cloud/instance'
import { PAIRING_INPUT_MAX_CHARACTERS } from './mobile-pairing-protocol-limits'

export const pairingLinkPrefix = `${applicationScheme}://pair`

// Match the raw authority before URL normalization so cameras, desktop and web agree.
export function extractPairingCodeFromUrl(input: string): string | null {
  if (input.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return null
  }
  const trimmed = input.trim()
  if (trimmed.slice(0, pairingLinkPrefix.length).toLowerCase() !== pairingLinkPrefix) {
    return null
  }
  const tail = trimmed.slice(pairingLinkPrefix.length)
  if (!/^\/?[?#]/.test(tail)) {
    return null
  }
  const hash = tail.indexOf('#')
  const query = (hash === -1 ? tail : tail.slice(0, hash)).replace(/^\//, '')
  if (query.startsWith('?')) {
    const code = new URLSearchParams(query).get('code')
    if (code) {
      return code
    }
  }
  return hash === -1 ? null : tail.slice(hash + 1) || null
}
