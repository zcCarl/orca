export function agentChannelRelayRoute(path: string): { channelId?: string; path: string } | null {
  if (!path.startsWith('/channel/')) {
    return { path }
  }
  const pinned = /^\/channel\/([^/]+)(\/.*)?$/.exec(path)
  if (!pinned) {
    return null
  }
  try {
    return { channelId: decodeURIComponent(pinned[1]!), path: pinned[2] || '/' }
  } catch {
    return null
  }
}
