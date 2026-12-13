import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
export type AccessMode = 'write' | 'full'

export const canonical = (path: string): Promise<string> => realpath(path)
export function beneath(root: string, target: string): boolean {
  const part = relative(root, target)
  return part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part)
}

export async function scopedDirectory(
  workspace: string,
  cwd: string | undefined,
  mode: AccessMode
): Promise<string> {
  let dir: string
  let root: string
  try {
    root = await canonical(workspace)
    dir = await canonical(resolve(root, cwd ?? '.'))
    if (!(await stat(dir)).isDirectory()) {
      throw new Error('Not a directory')
    }
  } catch {
    throw new Error('快速命令的 cwd 必须是存在的目录。')
  }
  if (mode === 'write' && !beneath(root, dir)) {
    throw new Error('快速命令的 cwd 必须在当前工作区里。工作区之外请用原生命令走会话的审批。')
  }
  return dir
}

export function requireNativeTool(): never {
  throw new Error(
    '当前会话权限只允许快速命令执行白名单内的简单读取。请用原生命令工具执行其余命令，走会话原有的审批或沙箱。'
  )
}

export async function checkPath(
  root: string,
  cwd: string,
  path: string,
  allowDirectory: boolean
): Promise<void> {
  try {
    const segments = path.split('/')
    // Keep the spelling given to Git Bash and the path checked by Windows equivalent.
    if (
      !path ||
      /^[-/]/.test(path) ||
      /[:\\]/.test(path) ||
      segments.some((part) => part === '..' || (part !== '.' && /[. ]$/.test(part)))
    ) {
      return requireNativeTool()
    }
    const file = await canonical(resolve(cwd, path))
    if (!beneath(root, file)) {
      return requireNativeTool()
    }
    const info = await stat(file)
    if (!info.isFile() && !(allowDirectory && info.isDirectory())) {
      return requireNativeTool()
    }
  } catch {
    requireNativeTool()
  }
}

export function restrictedEnvironment(
  inherited: NodeJS.ProcessEnv,
  root: string
): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(inherited).filter(([key]) => !/^(GIT_|RIPGREP_CONFIG_PATH$)/i.test(key))
  )
  const empty = process.platform === 'win32' ? 'NUL' : '/dev/null'
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: empty,
    GIT_CONFIG_SYSTEM: empty,
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_CEILING_DIRECTORIES: dirname(root)
  }
}
