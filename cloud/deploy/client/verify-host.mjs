import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extract } from 'tar'
import { orcadNodeRuntimeExecutable } from '../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { NODE_RUNTIME_ASSETS } from '../../../src/shared/node-runtime/node-runtime-pin.ts'
import { currentTarget } from '../../../config/scripts/orcad-distribution/prebuilds/server-build-target.mjs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

async function waitReady(server) {
  const timeout = setTimeout(() => server.kill(), 60000)
  try {
    for await (const line of createInterface({ input: server.stdout })) {
      if (!line.startsWith('{')) {
        continue
      }
      const message = JSON.parse(line)
      if (message.type === 'orca_server_ready') {
        return message
      }
    }
    throw new Error('Private host exited before readiness')
  } finally {
    clearTimeout(timeout)
  }
}

export async function verifyHost(unpack, runtime, namespace, issuer) {
  const home = join(unpack, 'synthetic')
  const work = join(home, 'repo')
  const data = join(home, 'data')
  const old = join(home, '.orca', 'linear-token.enc')
  const audit = join(home, 'audit')
  mkdirSync(work, { recursive: true })
  mkdirSync(join(home, '.orca'))
  writeFileSync(old, 'synthetic legacy file', { flag: 'wx' })
  const env = {
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    PATH: process.env.PATH,
    PATHEXT: process.env.PATHEXT,
    ComSpec: process.env.ComSpec,
    SHELL: process.platform === 'win32' ? undefined : '/bin/sh',
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: home,
    APPDATA: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    XDG_CONFIG_HOME: home,
    XDG_DATA_HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_USER_DATA: data,
    ORCA_USER_DATA_PATH: join(home, 'other'),
    PRIVATE_TEST_NETWORK: audit,
    PRIVATE_TEST_MANIFEST: `${issuer}/.well-known/orca-instance.json`
  }
  const options = { env, cwd: unpack, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  const node = join(unpack, runtime)
  for (const args of [
    ['init', '-b', 'main'],
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '--allow-empty',
      '-m',
      'seed'
    ]
  ]) {
    const git = spawnSync('git', args, { ...options, cwd: work, timeout: 15000 })
    assert.equal(git.status, 0, 'Isolated git fixture failed')
  }
  let calls = 0
  const preload = ['--import', new URL('./verify-host-network.mjs', import.meta.url).href]
  for (let attempt = 0; attempt < 2; attempt++) {
    const server = spawn(
      node,
      [
        ...preload,
        'orcad/orcad-server.js',
        '--bind',
        '127.0.0.1',
        '--refuse-public',
        '--port',
        '0',
        '--json'
      ],
      options
    )
    const stopped = once(server, 'exit')
    server.stderr.resume()
    try {
      const ready = await waitReady(server)
      assert.equal(new URL(ready.boundEndpoint).hostname, '127.0.0.1')
      assert.ok(ready.pairing.available)
      const pairing = new URL(ready.pairing.url).searchParams.get('code')
      assert.ok(pairing)
      const cli = (...args) => {
        calls++
        const response = spawnSync(
          node,
          [...preload, 'orcad/out/cli/index.js', ...args, '--json'],
          {
            ...options,
            encoding: 'utf8',
            timeout: 25000,
            env: { ...env, ORCA_PAIRING_CODE: pairing }
          }
        )
        let result
        try {
          result = JSON.parse(response.stdout)
        } catch {}
        if (response.status !== 0 || !result?.ok) {
          throw new Error(
            `Private CLI ${args.slice(0, 2).join(' ')} failed: ${result?.error?.code ?? response.status}`
          )
        }
        return result.result
      }
      const status = cli('status')
      assert.equal(status.runtime.runtimeId, ready.runtimeId)
      assert.ok(existsSync(join(data, `orca-private-${namespace}`)))
      assert.equal(readFileSync(old, 'utf8'), 'synthetic legacy file')
      if (attempt > 0) {
        continue
      }
      const { repo } = cli('repo', 'add', '--path', work)
      const { worktree } = cli(
        'worktree',
        'create',
        '--repo',
        `id:${repo.id}`,
        '--name',
        'synthetic',
        '--setup',
        'skip'
      )
      const { terminal } = cli(
        'terminal',
        'create',
        '--worktree',
        worktree.id,
        ...(process.platform === 'win32' ? ['--shell', 'cmd.exe'] : [])
      )
      const token = randomBytes(8).toString('hex')
      cli(
        'terminal',
        'send',
        '--terminal',
        terminal.handle,
        '--text',
        `"${node}" -e "console.log('ORCA_OK_'+'${token}')"`,
        '--enter'
      )
      let seen = false
      for (let i = 0; i < 20 && !seen; i++) {
        await delay(500)
        const result = cli('terminal', 'read', '--terminal', terminal.handle)
        seen = result.terminal.tail.join('\n').includes(`ORCA_OK_${token}`)
      }
      assert.ok(seen, 'Private terminal did not return the command result')
      cli('worktree', 'rm', '--worktree', worktree.id, '--force')
    } finally {
      if (server.exitCode === null && server.signalCode === null) {
        server.kill()
      }
      await stopped
    }
  }
  const events = readFileSync(audit, 'utf8').trim().split('\n')
  assert.equal(events.filter((e) => e === 'manifest-offline').length, 2)
  console.log(
    'Network counts',
    Object.fromEntries(
      [...new Set(events)].map((e) => [e, events.filter((value) => value === e).length])
    )
  )
  assert.ok(events.includes('tcp-local'))
  assert.ok(events.filter((e) => e === 'distribution-offline').length >= 2)
  assert.deepEqual(
    events.filter(
      (e) =>
        ![
          'tcp-local',
          'dns-local',
          'udp-local',
          'http-local',
          'manifest-offline',
          'distribution-offline'
        ].includes(e)
    ),
    []
  )
  console.log(
    'OK: isolated host, two offline boots, pairing, worktree and PTY;',
    calls,
    'CLI calls'
  )
}

const [, , archive, digest, receiptPath] = process.argv
assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'))
assert.equal(receipt.application, 'test.build.privateorca')
assert.equal(receipt.target, currentTarget())
assert.equal(receipt.nodeSha256, NODE_RUNTIME_ASSETS[receipt.target].executableSha256)
assert.match(receipt.namespace, /^[a-f0-9]{16}$/)
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
assert.equal(sha(archive), digest)
const unpack = mkdtempSync(join(tmpdir(), 'private-boot-'))
try {
  await extract({ file: archive, cwd: unpack, strict: true })
  const runtime = `runtimes/node-${receipt.nodeSha256}/${orcadNodeRuntimeExecutable(receipt.target)}`
  assert.equal(sha(join(unpack, runtime)), receipt.nodeSha256)
  for (const entry of ['orcad/orcad-server.js', 'orcad/out/cli/index.js']) {
    assert.equal(sha(join(unpack, entry)), receipt.sha256[entry])
  }
  await verifyHost(unpack, runtime, receipt.namespace, 'https://auth.build.test')
} finally {
  rmSync(unpack, { recursive: true, force: true, maxRetries: 5 })
}
