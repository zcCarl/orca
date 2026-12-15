import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ORCAD_PROFILE_PREFLIGHT_FLAG } from '../../../shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import { instanceHome } from '../../../shared/private-cloud/instance-home'
import {
  claimPrivateWindowsHome,
  privateWindowsHost
} from '../../../shared/private-cloud/windows-home'
import { resolveUserDataPath } from './orcad-app-paths'

if (privateWindowsHost) {
  // The standalone PTY probe requires a real cwd before any serving profile exists.
  const probe =
    process.argv[2] === ORCAD_PROFILE_PREFLIGHT_FLAG &&
    (process.argv.length === 4 || process.argv.length === 5)
  if (probe) {
    const temp = mkdtempSync(join(tmpdir(), 'orca-private-probe-'))
    process.once('exit', () => rmSync(temp, { recursive: true, force: true }))
    process.env.ORCA_USER_DATA = instanceHome(temp)
  }
  const data = resolveUserDataPath()
  process.env.ORCA_USER_DATA = data
  claimPrivateWindowsHome(data, probe)
}
