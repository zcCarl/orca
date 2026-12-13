import { stat } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { resolveGitBashPathAsync } from '../pty/shell-startup/git-bash'
import { resolveBundledRipgrepPathAsync } from '../ripgrep/bundled-ripgrep-path'
import { toBundledRipgrepPlatform } from '../../shared/ripgrep/bundled-ripgrep'
import { stripInheritedAgentSessionEnv } from '../../shared/agent-launch/startup/parent-agent-session-env'

export async function firstFile(paths: string[]): Promise<string | null> {
  for (const path of paths) {
    if (
      await stat(path).then(
        (info) => info.isFile(),
        () => false
      )
    ) {
      return path
    }
  }
  return null
}

export async function findBash(env: NodeJS.ProcessEnv): Promise<string | null> {
  if (process.platform !== 'win32') {
    return firstFile(['/bin/bash', '/usr/bin/bash'])
  }
  const bash = await resolveGitBashPathAsync({ env })
  if (!bash) {
    return null
  }
  const inner = join(dirname(dirname(bash)), 'usr', 'bin', 'bash.exe')
  return firstFile([inner, bash])
}

export async function shellRipgrep(): Promise<string | null> {
  const target = toBundledRipgrepPlatform(process.platform, process.arch)
  return target ? resolveBundledRipgrepPathAsync(target) : null
}

export async function bashEnvironment(
  bash: string,
  inherited: NodeJS.ProcessEnv
): Promise<NodeJS.ProcessEnv> {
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
  const windows = process.platform === 'win32'
  const keys = windows ? Object.keys(env).filter((key) => key.toUpperCase() === 'PATH') : ['PATH']
  const paths = keys.flatMap((key) => env[key]?.split(delimiter) ?? [])
  if (windows) {
    for (const key of keys) {
      delete env[key]
    }
    paths.unshift(dirname(bash), join(dirname(bash), '..', '..', 'mingw64', 'bin'))
  }
  const rg = await shellRipgrep()
  if (rg) {
    paths.push(dirname(rg))
  }
  env.PATH = [...new Set(paths.filter(Boolean))].join(delimiter)
  return env
}
