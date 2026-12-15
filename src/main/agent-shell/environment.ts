import { stat } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { resolveGitBashPathAsync } from '../pty/shell-startup/git-bash'
import { resolveBundledRipgrepPathAsync } from '../ripgrep/bundled-ripgrep-path'
import { toBundledRipgrepPlatform } from '../../shared/ripgrep/bundled-ripgrep'
import { stripInheritedAgentSessionEnv } from '../../shared/agent-launch/startup/parent-agent-session-env'

// Do not forward the launching pane, login credentials or arbitrary shell startup variables.
const HOST_VARIABLES = new Set(
  (
    'PATH HOME USER LOGNAME SHELL LANG LC_ALL LC_CTYPE LC_MESSAGES TZ TERM TMP TEMP TMPDIR ' +
    'APPDATA LOCALAPPDATA USERPROFILE USERNAME HOMEDRIVE HOMEPATH SYSTEMROOT SYSTEMDRIVE ' +
    'WINDIR COMSPEC PATHEXT PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 ' +
    'PROCESSOR_ARCHITECTURE NUMBER_OF_PROCESSORS OS GIT_INSTALL_ROOT'
  ).split(' ')
)

function shellHostVariables(inherited: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = { ORCA_BACKGROUND_LAUNCH: '1' }
  for (const [key, value] of Object.entries(inherited)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key
    if (value !== undefined && HOST_VARIABLES.has(name)) {
      env[name] = value
    }
  }
  return env
}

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
): Promise<Record<string, string>> {
  const env = shellHostVariables(inherited)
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
