import { runProcess } from '@orca/process-host'
import { lstat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import {
  beneath,
  canonical,
  checkPath,
  requireNativeTool,
  restrictedEnvironment
} from './permission-paths'

const gitFlags: Record<string, RegExp> = {
  status:
    /^-(?:s|b|sb|bs|u(?:no|normal|all)?)$|^--(?:short|branch|porcelain(?:=v?[12])?|untracked-files(?:=no|=normal|=all)?)$/,
  diff: /^-(?:p|U\d+|w|b)$|^--(?:cached|staged|stat|shortstat|numstat|name-only|name-status|check|no-color|color=never|no-renames|summary|patch|no-patch|exit-code|quiet)$/,
  log: /^-(?:\d+|p|n\d+)$|^--(?:oneline|decorate|no-decorate|all|graph|stat|name-only|name-status|no-color|max-count=\d+|format=[a-z]+)$/,
  show: /^-(?:p|s|U\d+)$|^--(?:stat|oneline|no-patch|name-only|name-status|no-color|format=[a-z]+)$/
}

export async function gitArgs(args: string[], root: string, cwd: string): Promise<string[]> {
  const verb = args[0] ?? ''
  const allowed = Object.hasOwn(gitFlags, verb) ? gitFlags[verb] : undefined
  if (!allowed) {
    return requireNativeTool()
  }
  let paths = verb === 'status'
  for (const arg of args.slice(1)) {
    if (arg === '--') {
      paths = true
      continue
    }
    if (arg.startsWith('-')) {
      if (!allowed.test(arg)) {
        return requireNativeTool()
      }
    } else if (paths) {
      await checkPath(root, cwd, arg, true)
    } else if (
      !/^[\w./@^~:+-]+$/.test(arg) ||
      isAbsolute(arg) ||
      arg.startsWith(':') ||
      arg.split('/').includes('..')
    ) {
      return requireNativeTool()
    }
  }
  const safeguards =
    verb === 'status'
      ? ['--ignore-submodules=all']
      : [
          '--no-ext-diff',
          '--no-textconv',
          ...(verb === 'diff' ? ['--ignore-submodules=all'] : ['--no-show-signature'])
        ]
  // diff.submodule=diff|log in the local config makes log -p/show open the submodule's repository, whose .git file can
  // point anywhere (2026-12-10 review: it printed a repository outside the workspace). "short" only prints the commit ids.
  return [
    '--no-pager',
    '--no-optional-locks',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.untrackedCache=false',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'diff.submodule=short',
    verb,
    ...safeguards,
    ...args.slice(1)
  ]
}

export async function checkRepository(
  bin: string,
  root: string,
  cwd: string,
  signal?: AbortSignal
): Promise<void> {
  const options = {
    cwd,
    env: restrictedEnvironment(process.env, root),
    timeoutMs: 3000,
    maxOutputBytes: 64 * 1024,
    signal
  }
  try {
    const dirs = await runProcess({
      program: bin,
      args: ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'],
      ...options
    })
    if (dirs.code !== 0 || dirs.timedOut) {
      return requireNativeTool()
    }
    const paths = dirs.stdout
      .trimEnd()
      .split(/\r?\n/)
      .map((path) => resolve(cwd, path))
    if (
      paths.length !== 3 ||
      (await Promise.all(paths.map(canonical))).some((path) => !beneath(root, path))
    ) {
      return requireNativeTool()
    }
    const keys = await runProcess({
      program: bin,
      args: ['config', '--name-only', '--null', '--list', '--includes'],
      ...options
    })
    if (keys.code !== 0 || keys.timedOut) {
      return requireNativeTool()
    }
    // Local filters can run code in status/diff, and partial clones can reach a remote while reading objects. A local
    // gpg.* program runs whenever log/show verify a signed commit (%G? from a pretty.<name> alias or format.pretty;
    // 2026-12-10 review: an agent that can edit .git/config got its own program run through a restricted `git log`).
    if (
      keys.stdout
        .split('\0')
        .some((key) =>
          /^(?:(?:filter|include|includeif|gpg)\.|remote\..+\.promisor$|extensions\.partialclone$)/i.test(
            key
          )
        )
    ) {
      return requireNativeTool()
    }
    for (const dir of paths.slice(1)) {
      if (
        await lstat(join(dir, 'objects', 'info', 'alternates')).then(
          () => true,
          (error: NodeJS.ErrnoException) => error.code !== 'ENOENT'
        )
      ) {
        return requireNativeTool()
      }
    }
  } catch {
    return requireNativeTool()
  }
}
