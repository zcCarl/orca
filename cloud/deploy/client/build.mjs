import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { resolvePnpmCliInvocation } from '../../../config/scripts/tool-invocation/pnpm-cli-invocation.mjs'
import { currentTarget } from '../../../config/scripts/orcad-distribution/prebuilds/server-build-target.mjs'
import {
  NODE_RUNTIME_PIN,
  NODE_RUNTIME_ASSETS
} from '../../../src/shared/node-runtime/node-runtime-pin.ts'

const args = process.argv.slice(2)
const offline = args[4] === '--pnpm-offline'
if (args.length !== (offline ? 5 : 4)) {
  throw new Error(
    'node cloud/deploy/client/build.mjs <public-dir> <fingerprint> <app.id> <new-directory> [--pnpm-offline]'
  )
}
const target = currentTarget()
const version = NODE_RUNTIME_PIN.version
if (
  process.versions.node !== version ||
  createHash('sha256').update(readFileSync(process.execPath)).digest('hex') !==
    NODE_RUNTIME_ASSETS[target]?.executableSha256
) {
  throw new Error('Use the pinned Node ' + version + ' executable for ' + target)
}
const cwd = resolve(args[3])
const env = {
  ...process.env,
  ORCA_BACKGROUND_LAUNCH: '1',
  CI: 'true',
  HUSKY: '0',
  ORCA_PNPM_GLOBAL_VIRTUAL_STORE: '0'
}
for (const name of Object.keys(env)) {
  if (
    /^(?:ORCAD_|ORCA_(?!BACKGROUND_LAUNCH$|PNPM_GLOBAL_VIRTUAL_STORE$)|ELECTRON_RUN_AS_NODE|CSC_|GH_TOKEN$|GITHUB_TOKEN$|NODE_OPTIONS$|NODE_PATH$|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$)/i.test(
      name
    )
  )
    delete env[name]
}
if (process.platform === 'win32') env.TrackFileAccess = 'false'
const options = { env, stdio: 'inherit', windowsHide: true }
const node = (file, ...rest) =>
  execFileSync(
    process.execPath,
    ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', file, ...rest],
    { ...options, cwd }
  )
const runner = resolvePnpmCliInvocation()
const pnpm = (...params) =>
  execFileSync(runner.command, [...runner.prefixArgs, ...params], {
    ...options,
    cwd,
    shell: runner.shell
  })
const install = [
  'install',
  '--frozen-lockfile',
  '--ignore-scripts',
  '--config.packageImportMethod=copy',
  ...(offline ? ['--offline'] : [])
]

execFileSync(
  process.execPath,
  [join(import.meta.dirname, 'stage.mjs'), ...args.slice(0, 4)],
  options
)
pnpm(...install)
pnpm('rebuild', 'bun')
pnpm('--dir', 'mobile', ...install)
pnpm('--dir', 'mobile', 'run', 'postinstall')
node('config/scripts/workspace-package-build/build-workspace-packages.mjs')
node('config/scripts/remote-host-build/wsl-guest/build-wsl-guest.mjs')
node('config/scripts/cli-build/build-cli.mjs')
node('config/scripts/cli-build/verify-cli-bin.mjs', '--fix-executable', '--fix-package-json')
node('config/scripts/desktop-build/execution/run-electron-vite-build.mjs')
pnpm('run', 'verify:built-skills-cli')
pnpm('run', 'build:web-from-renderer:manifest')
pnpm('run', 'build:mobile-web')
if (process.platform === 'win32') {
  node(
    'config/scripts/native-build/windows/build-windows-process-tree-addon.mjs',
    '--arch=' + process.arch
  )
}
node('config/scripts/orcad-distribution/prebuilds/build-orcad-node.mjs')
node('config/scripts/orcad-distribution/template/build-orcad-template.mjs', '--targets', target)
const result = execFileSync(
  process.execPath,
  [join(import.meta.dirname, 'verify.mjs'), resolve(args[0]), args[1], args[2], cwd],
  { env, windowsHide: true, encoding: 'utf8' }
)
writeFileSync(join(cwd, 'out', 'private-client.json'), result, { flag: 'wx' })
process.stdout.write(result)
