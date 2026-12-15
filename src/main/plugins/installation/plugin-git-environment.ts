import { privateInstanceExpired, privateOrigins } from '../../../shared/private-cloud/instance'
/** Overrides any user `protocol.<helper>.allow`, so an insteadOf rewrite cannot reach a custom
 *  git-remote-* helper; a stricter inherited allowlist still narrows it. */
export function pluginGitAllowedProtocols(inherited = process.env.GIT_ALLOW_PROTOCOL): string {
  const allowed = privateOrigins ? ['https'] : ['https', 'ssh']
  if (inherited === undefined) {
    return allowed.join(':')
  }
  const narrowed = new Set(inherited.split(':'))
  // An empty list allows no transport, matching Git's reading of an empty variable.
  return allowed.filter((name) => narrowed.has(name)).join(':')
}

export function pluginGitEnvironment(args: string[]) {
  if (privateInstanceExpired()) {
    throw new Error('private_instance_expired')
  }
  const env = { ...process.env, GIT_ALLOW_PROTOCOL: pluginGitAllowedProtocols() }
  if (privateOrigins) {
    // Catalog reads must not inherit an insteadOf rewrite, credentials, or redirects.
    Object.assign(env, {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_COUNT: '0',
      GIT_CONFIG_PARAMETERS: '',
      GIT_TERMINAL_PROMPT: '0'
    })
    args = ['-c', 'http.followRedirects=false', '-c', 'credential.helper=', ...args]
  }
  return { args, env }
}
