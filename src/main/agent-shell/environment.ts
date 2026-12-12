import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { resolveGitBashPath } from '../pty/shell-startup/git-bash'
import { stripInheritedAgentSessionEnv } from '../../shared/agent-launch/startup/parent-agent-session-env'

export function findBash(env: NodeJS.ProcessEnv): string | null {
  if (process.platform !== 'win32') {
    return ['/bin/bash', '/usr/bin/bash'].find(existsSync) ?? null
  }
  const bash = resolveGitBashPath({ env })
  if (!bash) {
    return null
  }
  const inner = join(dirname(dirname(bash)), 'usr', 'bin', 'bash.exe')
  return existsSync(inner) ? inner : bash
}

export function bashEnvironment(bash: string, inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...inherited, ORCA_BACKGROUND_LAUNCH: '1' }
  stripInheritedAgentSessionEnv(env)
  for (const key of Object.keys(env)) {
    if (
      /^(BASH_ENV|ENV|SHELLOPTS|BASHOPTS|CDPATH|BASH_FUNC_.*|ORCA_.*(?:TOKEN|SECRET)|ELECTRON_RUN_AS_NODE)$/i.test(
        key
      )
    ) {
      delete env[key]
    }
  }
  if (process.platform === 'win32') {
    const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'Path'
    env[key] = [dirname(bash), join(dirname(bash), '..', '..', 'mingw64', 'bin'), env[key]]
      .filter(Boolean)
      .join(delimiter)
  }
  return env
}
