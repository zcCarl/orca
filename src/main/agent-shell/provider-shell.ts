import { readFile, stat } from 'node:fs/promises'
import { join, delimiter, isAbsolute } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  readEnvironmentVariable,
  overlayEnvironmentVariables
} from '../../shared/shell/launch/environment-overlay'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot
} from '../worker-threads/worker-thread-entry-path'
import { writePiExtensionFile } from '../pi/rpc/launch/pi-extension-file'
import { resolveGitBashPathAsync } from '../pty/shell-startup/git-bash'

const standardShell = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'

async function adapterPath(name = 'pwsh.exe'): Promise<string | null> {
  const layout = currentWorkerEntryLayout(__dirname)
  const checkout = resolveDevCheckoutRoot(layout)
  const root = layout.isPackaged ? (layout.resourcesPath ?? getAppEnvironment().getAppPath()) : null
  const folder = root
    ? join(root, 'bin')
    : checkout
      ? join(checkout, 'native', 'windows-cli-launcher', '.build')
      : null
  if (!folder || (name === 'pwsh.exe' && !(await stat(standardShell)).isFile())) {
    return null
  }
  const adapter = join(folder, 'agent-shell', name)
  return (await stat(adapter)).isFile() ? adapter : null
}

export async function providerShellEnvironment(
  provider: string,
  env: Record<string, string>,
  version?: string | null
): Promise<Record<string, string>> {
  if (process.platform !== 'win32') {
    return env
  }
  const value = (key: string) => readEnvironmentVariable(env, key) ?? process.env[key]
  if (
    provider === 'claude' &&
    !value('CLAUDE_CODE_SHELL') &&
    !value('ORCA_AGENT_GIT_BASH') &&
    !value('ORCA_AGENT_GIT_BASH_PINNED')
  ) {
    const pinned = value('CLAUDE_CODE_GIT_BASH_PATH')
    const bash = await resolveGitBashPathAsync({ env }).catch(() => null)
    if (
      !bash ||
      (pinned && pinned.toLowerCase() !== bash.toLowerCase()) ||
      !isAbsolute(bash) ||
      !/\\(?:portable)?git\\bin\\bash\.exe$/i.test(bash)
    ) {
      return env
    }
    const adapter = await adapterPath('bash.exe').catch(() => null)
    return adapter
      ? overlayEnvironmentVariables(
          env,
          {
            CLAUDE_CODE_GIT_BASH_PATH: adapter,
            ORCA_AGENT_GIT_BASH: pinned || bash,
            ...(pinned ? { ORCA_AGENT_GIT_BASH_PINNED: '1' } : {})
          },
          process.platform
        )
      : env
  }
  let key: string
  if (provider === 'codex' && !value('CODEX_POWERSHELL_PATH') && !value('CODEX_EXEC_SERVER_URL')) {
    key = 'CODEX_POWERSHELL_PATH'
  } else if (
    (provider === 'opencode' || provider === 'opencode2') &&
    /^v?2\./.test(version ?? '') &&
    (!value('SHELL') || value('SHELL')?.toLowerCase() === standardShell.toLowerCase())
  ) {
    key = 'SHELL'
  } else if (
    provider === 'gemini' &&
    value('ComSpec')?.toLowerCase() === standardShell.toLowerCase()
  ) {
    // Gemini also uses ComSpec for non-tool subprocesses. Never change its shell language.
    key = 'ComSpec'
  } else {
    return env
  }
  try {
    const adapter = await adapterPath()
    if (!adapter) {
      return env
    }
    // Don't substitute a different installation or a checkout-relative executable.
    for (const entry of (value('PATH') ?? '').split(delimiter)) {
      const dir = entry.replace(/^"|"$/g, '')
      if (!dir) {
        continue
      }
      if (!isAbsolute(dir)) {
        return env
      }
      const candidate = join(dir, 'pwsh.exe')
      if (candidate.toLowerCase() === standardShell.toLowerCase()) {
        return overlayEnvironmentVariables(
          env,
          {
            [key]: adapter,
            ...(key === 'SHELL' && value('SHELL') ? { ORCA_AGENT_PS_PINNED: '1' } : {})
          },
          process.platform
        )
      }
      if (
        await stat(candidate).then(
          () => true,
          (error: NodeJS.ErrnoException) => error.code !== 'ENOENT'
        )
      ) {
        return env
      }
    }
  } catch {
    // A missing optional helper leaves native shell selection untouched.
  }
  return env
}

export async function dshShellArgs(
  directory: string,
  home: string,
  args: readonly string[]
): Promise<string[]> {
  if (process.platform !== 'win32' || args.some((arg) => arg.startsWith('--patch'))) {
    return []
  }
  try {
    const adapter = await adapterPath()
    if (!adapter) {
      return []
    }
    for (const file of [
      'cordis.patch.yml',
      'profiles/acp/cordis.patch.yml',
      'settings.yml',
      'settings.yaml',
      'storages/settings.json'
    ]) {
      const content = await readFile(join(home, file), 'utf8').catch(
        (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? '' : null)
      )
      if (content === null || /pwshPath|pwsh-sandbox/.test(content)) {
        return []
      }
    }
    const patch = JSON.stringify([{ id: 'pwsh-sandbox', config: { pwshPath: adapter } }])
    const path = await writePiExtensionFile(directory, 'orca-agent-shell.patch.json', patch)
    return ['--patch', path]
  } catch {
    return []
  }
}
