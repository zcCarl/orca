import { basename, join, resolve } from 'node:path'
import { privateFolder } from './instance-folder'

/** CLI, Electron and daemon overrides can already name the instance's home. */
export function instanceHome(root: string): string {
  if (!privateFolder) {
    return root
  }
  const absolute = resolve(root)
  return basename(absolute) === privateFolder ? absolute : join(absolute, privateFolder)
}

export function privateUserDataOverride(
  env: NodeJS.ProcessEnv,
  isDev: boolean
): string | undefined {
  const root = env.ORCA_USER_DATA_PATH || (isDev && env.ORCA_DEV_USER_DATA_PATH)
  return privateFolder && root ? instanceHome(root) : undefined
}
