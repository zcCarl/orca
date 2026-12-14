import { trustedRelayOrigin } from '../../../../shared/private-cloud/instance'
// Mirror relay-contract AssignmentResponse.alternateCellUrls: at most two origins.
const RELAY_MAX_ALTERNATE_CELL_URLS = 2

export function isAllowedRelayOrigin(value: string): boolean {
  if (!trustedRelayOrigin(value)) {
    return false
  }
  try {
    const url = new URL(value)
    const loopback =
      url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
    return (
      url.origin === value && (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
    )
  } catch {
    return false
  }
}

export function isCanonicalHttpsOrigin(value: string): boolean {
  if (!trustedRelayOrigin(value)) {
    return false
  }
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value
  } catch {
    return false
  }
}

// Drop entries that are invalid, duplicate, or equal to cellUrl instead of failing the answer.
export function relayAlternateCellUrls(value: unknown, cellUrl: string): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const kept: string[] = []
  for (const entry of value.slice(0, RELAY_MAX_ALTERNATE_CELL_URLS)) {
    if (
      typeof entry === 'string' &&
      entry.length <= 2048 &&
      entry !== cellUrl &&
      !kept.includes(entry) &&
      isCanonicalHttpsOrigin(entry)
    ) {
      kept.push(entry)
    }
  }
  return kept.length > 0 ? kept : undefined
}

// Keep authOrigin only when it is a canonical https origin this assignment already connects to.
export function relayAuthOrigin(
  value: unknown,
  cellUrl: string,
  alternateCellUrls: string[] | undefined
): string | undefined {
  if (typeof value !== 'string' || !isCanonicalHttpsOrigin(value)) {
    return undefined
  }
  return value === cellUrl || alternateCellUrls?.includes(value) ? value : undefined
}
