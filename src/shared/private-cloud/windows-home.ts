import { lstatSync, mkdirSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { errnoCodeOrUnknown } from '../errors/errno-code'
import { privateFolder } from './instance-folder'
import { instanceHome, privateUserDataOverride } from './instance-home'

export const privateWindowsHost = process.platform === 'win32' && !!privateFolder

// A terminal from another installation can carry provider roots outside the new home.
const providerRoot =
  /^(?:(?:ORCA_)?(?:CLAUDE|OPENCLAUDE|CODEX|CLINE|GEMINI|COPILOT|GROK|KIRO|CURSOR|DSH|DEVIN|KIMI|JCODE|HERMES|MIMOCODE|OPENCODE|OPENCLAW|QODER|QODERCN|QWEN|CODEBUDDY|ZCODE|PI|OMP|PRIME_AGENT|ANTIGRAVITY|AMP|FACTORY|DROID|XDG)_(?:.*_)?(?:HOME|DIR|ROOT|CONFIG|PATH|HOME_OVERRIDE)|ZDOTDIR|ORCA_CLI_INSTALL_PATH)$/i

function ensureOwnedDirectory(path: string): void {
  // Revalidate every component on the second startup pass without creating it twice.
  for (let attempt = 0; attempt < 2; attempt++) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat) {
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error('invalid_private_home')
      }
      return
    }
    if (attempt === 0) {
      mkdirSync(path, { recursive: true, mode: 0o700 })
    }
  }
  throw new Error('invalid_private_home')
}

// Run before any provider singleton caches homedir(). Keep Electron and CLI metadata at the original pinned location.
export function claimPrivateWindowsHome(userData: string, create = true): void {
  if (!privateWindowsHost) {
    return
  }
  if (!isAbsolute(userData) || basename(userData) !== privateFolder) {
    throw new Error('invalid_private_profile')
  }
  const home = join(userData, 'agent-home')
  const roaming = join(home, 'AppData', 'Roaming')
  const local = join(home, 'AppData', 'Local')
  if (create) {
    for (const dir of [userData, home, join(home, 'AppData'), roaming, local]) {
      ensureOwnedDirectory(dir)
    }
  }
  for (const key of Object.keys(process.env)) {
    if (providerRoot.test(key)) {
      delete process.env[key]
    }
  }
  const root = parse(home).root
  Object.assign(process.env, {
    ORCA_USER_DATA_PATH: userData,
    HOME: home,
    USERPROFILE: home,
    HOMEDRIVE: root.slice(0, -1),
    HOMEPATH: home.slice(root.length - 1),
    APPDATA: roaming,
    LOCALAPPDATA: local
  })
  if (homedir() !== home) {
    throw new Error('private_home_not_selected')
  }
}

export function claimPrivateDesktopHome(
  expectedFolder: string,
  isDev: boolean,
  create = true
): void {
  if (expectedFolder !== privateFolder) {
    throw new Error('private_home_instance_mismatch')
  }
  if (!privateWindowsHost) {
    return
  }
  const override = privateUserDataOverride(process.env, isDev)
  const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
  if (!override && !isAbsolute(appData)) {
    throw new Error('invalid_private_appdata')
  }
  claimPrivateWindowsHome(
    override ?? instanceHome(isDev ? join(appData, 'orca-dev') : appData),
    create
  )
}

// Do not follow a pre-isolation MCP ledger or an agent's custom launch setting back to a shared profile.
export async function allowsManagedAgentPath(path: string): Promise<boolean> {
  if (!privateWindowsHost) {
    return true
  }
  const data = process.env.ORCA_USER_DATA_PATH
  if (!data || basename(data) !== privateFolder || !isAbsolute(path)) {
    return false
  }
  const offset = relative(data, resolve(path))
  if (isAbsolute(offset) || offset === '..' || offset.startsWith(`..${sep}`)) {
    return false
  }
  let current = data
  for (const part of ['', ...offset.split(sep).filter(Boolean)]) {
    current = join(current, part)
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        return false
      }
    } catch (error) {
      if (part && errnoCodeOrUnknown(error) === 'ENOENT') {
        break
      }
      throw error
    }
  }
  return true
}
