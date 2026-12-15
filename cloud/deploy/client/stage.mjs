import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from 'node:path'
import { compileInstance } from '../vps/client.mjs'

const root = realpathSync(resolve(import.meta.dirname, '../../..'))
const [, , directory, fingerprint, application, destination] = process.argv
if (!destination || process.argv.length !== 6) {
  throw new Error(
    'node cloud/deploy/client/stage.mjs <public-dir> <fingerprint> <app.id> <new-directory>'
  )
}
const deployment = compileInstance(resolve(directory), fingerprint, application)
const target = join(realpathSync(dirname(resolve(destination))), basename(resolve(destination)))
const offset = relative(root, target)
if (!isAbsolute(offset) && !offset.startsWith('..' + sep))
  throw new Error('Stage outside the source tree')
const config = 'src/shared/private-cloud/deployment.json'
if (JSON.parse(readFileSync(join(root, config), 'utf8')).kind !== 'upstream') {
  throw new Error('Start with an unconfigured checkout')
}

const inputs = [
  'config',
  'src',
  'resources',
  'native',
  'mobile',
  'cloud/packages',
  'cloud/tsconfig.base.json',
  'skill-guides',
  'skill-stubs',
  'skills',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'electron.vite.config.ts',
  'vite.web.config.ts',
  'tsconfig.json',
  'components.json',
  'LICENSE',
  'README.md'
]
const paths = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...inputs],
  { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 }
).split('\0')
mkdirSync(target)
const gitOptions = { cwd: root, encoding: 'utf8', windowsHide: true }
execFileSync(
  'git',
  ['clone', '--no-checkout', '--shared', '--single-branch', '--no-tags', '--', root, target],
  gitOptions
)
execFileSync('git', ['-C', target, 'remote', 'remove', 'origin'], gitOptions)
if (
  execFileSync('git', ['rev-parse', 'HEAD'], gitOptions) !==
  execFileSync('git', ['-C', target, 'rev-parse', 'HEAD'], gitOptions)
) {
  throw new Error('Build source changed while staging')
}
for (const file of new Set(paths)) {
  if (!file || file === config) continue
  if (
    /(^|\/)(\.env(?:\..*)?|\.npmrc|(?:private-)?google-services\.json|GoogleService-Info\.plist|local\.properties)$|\.(key|p12|pfx|jks|keystore|mobileprovision)$/i.test(
      file
    )
  )
    continue
  const source = join(root, file)
  const stat = lstatSync(source, { throwIfNoEntry: false })
  if (!stat) continue
  if (!stat.isFile() || realpathSync(source) !== source)
    throw new Error('Unexpected link or non-file: ' + file)
  const output = join(target, file)
  mkdirSync(dirname(output), { recursive: true })
  copyFileSync(source, output)
}
writeFileSync(join(target, config), JSON.stringify(deployment, null, 2) + '\n', { flag: 'wx' })
console.log('Staged', deployment.namespace, 'revision', deployment.revision, 'at', target)
