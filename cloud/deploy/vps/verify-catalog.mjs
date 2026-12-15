import { catalogServer } from './catalog.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const root = await mkdtemp(join(tmpdir(), 'orca-git-journey-'))
const server = catalogServer(root)
try {
  const git = async (...args) =>
    (
      await promisify(execFile)('git', args, {
        cwd: root,
        windowsHide: true,
        timeout: 15000,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: 'file:http'
        }
      })
    ).stdout.trim()
  const dir = join(root, 'catalog', 'official.git')
  await mkdir(join(root, 'catalog'))
  await git('init', '-b', 'main', 'work')
  const fixture = JSON.stringify({ name: 'Private plugins', owner: 'catalog', plugins: [] })
  await writeFile(join(root, 'work', 'orca-marketplace.json'), fixture)
  await git('-C', 'work', 'add', 'orca-marketplace.json')
  await git(
    '-C',
    'work',
    '-c',
    'user.name=Synthetic',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'synthetic'
  )
  await git('clone', '--bare', '--no-local', 'work', dir)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}/catalog/official.git`
  assert.equal((await fetch(url + '/info/refs?service=git-upload-pack')).status, 404)
  await writeFile(join(dir, 'git-daemon-export-ok'), '')
  assert.equal((await fetch(url + '/info/refs?service=git-receive-pack')).status, 404)
  const commit = await git('-C', 'work', 'rev-parse', 'HEAD')
  assert.equal(await git('ls-remote', url, 'refs/heads/main'), commit + '\trefs/heads/main')
  await git('clone', '--depth=1', '--filter=blob:none', '--no-checkout', url, 'copy')
  assert.equal(await git('-C', 'copy', 'show', 'HEAD:orca-marketplace.json'), fixture)
  console.log('OK: private Git discovery, shallow filtered clone, blob read, export boundaries')
} finally {
  server.close()
  server.closeAllConnections()
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
