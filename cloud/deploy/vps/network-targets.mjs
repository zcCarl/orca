const repositories = new Set([
  'orca',
  'orca-cloud',
  'orca-hourly',
  'orca-adhoc',
  'orca-plugins',
  'orca-community-plugins',
  'orca-multipass-recipes',
  'orca-excalidraw'
])

export function officialHost(name) {
  return /(?:^|\.)(?:onorca|orca)\.dev\.*$/i.test(name)
}

export function officialRepository(owner, repo) {
  return owner === 'stablyai' && repositories.has(repo?.replace(/\.git$/, ''))
}

function githubTarget(host, parts) {
  switch (host) {
    case 'api.github.com':
      if (parts[0] !== 'repos') return false
      return officialRepository(parts[1], parts[2])
    case 'github.com':
    case 'www.github.com':
      if (parts[0] === 'apps' && parts[1] === 'orca-ide') return true
      return officialRepository(parts[0], parts[1])
    case 'codeload.github.com':
    case 'raw.github.com':
    case 'raw.githubusercontent.com':
    case 'media.githubusercontent.com':
      if (host === 'media.githubusercontent.com' && parts[0] === 'media') parts.shift()
      return officialRepository(parts[0], parts[1])
    default:
      return false
  }
}

export function requestTarget(origin, path) {
  try {
    const url = new URL(origin)
    const host = url.hostname.toLowerCase().replace(/\.+$/, '')
    if (officialHost(host)) return 'official'
    if (typeof path !== 'string' || !path.startsWith('/')) return 'unknown'
    // Use the actual socket's origin even for a request path starting with two slashes.
    const target = new URL(url.origin + path)
    const decoded = decodeURIComponent(target.pathname).toLowerCase()
    const normalized = new URL(url.origin + decoded).pathname
    const parts = normalized.split('/').filter(Boolean)
    if (githubTarget(host, parts)) return 'official'
    if (
      host === 'onorca-cloud.firebasestorage.app' ||
      (host.endsWith('.googleapis.com') &&
        parts.some((p, i) => p === 'onorca-cloud' && parts[i - 1] === 'projects'))
    ) {
      return 'official'
    }
    return 'other'
  } catch {
    return 'unknown'
  }
}
