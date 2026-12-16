import { app } from 'electron'

/** Set when packaging a personal build (MAIN_VITE_ORCA_LOCAL_BUILD=1). */
const isLocalBuild: boolean = import.meta.env.MAIN_VITE_ORCA_LOCAL_BUILD === '1'

/**
 * Whether this app may check for and install releases. Local builds of a fork must not, or
 * the official signed release would replace them.
 */
export function canSelfUpdate(): boolean {
  return app.isPackaged && !isLocalBuild
}
