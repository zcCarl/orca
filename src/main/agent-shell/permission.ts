import { gitArgs, checkRepository } from './git-permission'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { quoteBash } from './worker'
import { shellRipgrep, firstFile } from './environment'
import { resolveExecutableCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { canonical, checkPath, requireNativeTool } from './permission-paths'
export { scopedDirectory, restrictedEnvironment } from './permission-paths'
export type { AccessMode } from './permission-paths'

/** Only used to turn the restricted whitelist into literal arguments. Full access goes straight to Bash. */
function words(cmd: string): string[] {
  if (/[\r\n\0]/.test(cmd)) {
    return requireNativeTool()
  }
  const parts = cmd.trim().match(/(?:"[^"]*"|'[^']*'|[^\s'"\x60$()<>;|&\\*?]+)(?=\s|$)|\S+/g) ?? []
  return parts.map((part) => {
    if (/^'[^']*'$/.test(part)) {
      return part.slice(1, -1)
    }
    if (/^"[^"\\$\x60]*"$/.test(part)) {
      return part.slice(1, -1)
    }
    if (/^[^\s'"\x60$()<>;|&\\*?~]+$/.test(part)) {
      return part
    }
    return requireNativeTool()
  })
}

const reads: Record<string, RegExp> = {
  ls: /^-[aAblh1tSrFd]+$|^--(?:all|almost-all|human-readable|directory|reverse)$/,
  cat: /^-[AbEnsTuv]+$|^--(?:number|number-nonblank|show-all)$/,
  head: /^-\d+$|^--(?:lines|bytes)=-?\d+$/,
  wc: /^-[clmwL]+$|^--(?:bytes|chars|lines|words|max-line-length)$/
}
const rgFlags = /^-[nNiIFSuwvcoxH]+$/
const rgLong = new Set([
  '--files',
  '--hidden',
  '--no-ignore',
  '--no-heading',
  '--heading',
  '--line-number',
  '--column',
  '--fixed-strings',
  '--ignore-case',
  '--smart-case',
  '--count',
  '--count-matches',
  '--files-with-matches',
  '--files-without-match',
  '--invert-match',
  '--only-matching',
  '--word-regexp',
  '--line-regexp'
])
const fdFlags = new Set([
  '-H',
  '--hidden',
  '-I',
  '--no-ignore',
  '-s',
  '--case-sensitive',
  '-i',
  '--ignore-case',
  '-g',
  '--glob',
  '-F',
  '--fixed-strings',
  '-a',
  '--absolute-path',
  '--full-path'
])

async function checkArgs(tool: string, args: string[], root: string, cwd: string): Promise<void> {
  let options = true
  let explicitPattern = false
  let filesOnly = false
  const operands: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (options && arg === '--') {
      options = false
      continue
    }
    if (options && arg.startsWith('-')) {
      if (
        tool === 'head' &&
        /^(-n|-c|--lines|--bytes)$/.test(arg) &&
        /^-?\d+$/.test(args[i + 1] ?? '')
      ) {
        i++
        continue
      }
      if (reads[tool]?.test(arg) || (tool === 'fd' && fdFlags.has(arg))) {
        continue
      }
      if (tool === 'rg') {
        if (
          rgLong.has(arg) ||
          rgFlags.test(arg) ||
          /^--(?:after-context|before-context|context|max-count)=\d+$/.test(arg)
        ) {
          if (arg === '--files') {
            filesOnly = true
          }
          continue
        }
        if (/^(-[mABC]|--max-count)$/.test(arg) && /^\d+$/.test(args[i + 1] ?? '')) {
          i++
          continue
        }
        if (
          /^(-g|--glob|-e|--regexp)$/.test(arg) &&
          args[i + 1] !== undefined &&
          !args[i + 1]!.startsWith('-')
        ) {
          if (arg === '-e' || arg === '--regexp') {
            explicitPattern = true
          }
          i++
          continue
        }
      }
      return requireNativeTool()
    }
    operands.push(arg)
  }
  if (tool === 'fd' || (tool === 'rg' && !filesOnly && !explicitPattern)) {
    operands.shift()
  }
  for (const operand of operands) {
    await checkPath(root, cwd, operand, tool === 'ls' || tool === 'rg' || tool === 'fd')
  }
}

async function executable(tool: string, bash: string): Promise<string | null> {
  if (tool === 'rg') {
    const rg = await shellRipgrep()
    if (rg) {
      return rg
    }
  }
  if (process.platform !== 'win32') {
    return firstFile([join('/usr/bin', tool), join('/bin', tool), join('/usr/local/bin', tool)])
  }
  const filename = `${tool}.exe`
  const gitDir = dirname(bash)
  if (tool === 'git') {
    const installed = join(gitDir, '..', '..', 'mingw64', 'bin', filename)
    if (await firstFile([installed])) {
      return installed
    }
  }
  const bundled = join(gitDir, filename)
  if (await firstFile([bundled])) {
    return bundled
  }
  const found = await resolveExecutableCommandAsync(filename)
  return found && isAbsolute(found) && basename(found).toLowerCase() === filename ? found : null
}

export function restrictedPreparer(
  workspace: string,
  cwd: string,
  bash: string,
  signal?: AbortSignal
): (cmd: string) => Promise<string> {
  let rootPath: Promise<string> | undefined
  let repo: Promise<void> | undefined
  return async (cmd) => {
    const [tool = '', ...args] = words(cmd)
    if (tool !== 'git' && tool !== 'rg' && tool !== 'fd' && !Object.hasOwn(reads, tool)) {
      return requireNativeTool()
    }
    const root = await (rootPath ??= canonical(workspace))
    const bin = await executable(tool, bash)
    if (!bin) {
      throw new Error(`快速命令找不到 ${tool}。请用原生命令工具。`)
    }
    if (tool === 'git') {
      args.splice(0, args.length, ...(await gitArgs(args, root, cwd)))
      await (repo ??= checkRepository(bin, root, cwd, signal))
    } else {
      await checkArgs(tool, args, root, cwd)
    }
    if (tool === 'rg') {
      args.unshift('--no-config')
    }
    return [process.platform === 'win32' ? bin.replaceAll('\\', '/') : bin, ...args]
      .map(quoteBash)
      .join(' ')
  }
}
