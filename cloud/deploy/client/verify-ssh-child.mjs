import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'

assert.ok(existsSync('/run/orca-test/isolated'))
assert.ok(process.env.SSH_CONNECTION?.startsWith('127.0.0.1 '))
const lines = createInterface({ input: process.stdin })
const { node, args, env, cwd, server } = await new Promise((resolve) =>
  lines.once('line', (line) => resolve(JSON.parse(line)))
)
assert.match(cwd, /^\/home\/ubuntu\/private-account-[A-Za-z0-9]+$/)
assert.match(
  node,
  /^\/home\/ubuntu\/\.orca-private-[a-f0-9]{16}-remote\/runtimes\/node-[a-f0-9]{64}\/bin\/node$/
)
assert.ok(env.HOME.startsWith(cwd + '/'))
assert.equal(env.ORCA_BACKGROUND_LAUNCH, '1')
assert.ok(!env.ORCA_PAIRING_CODE && !env.SSH_AUTH_SOCK && !env.ORCA_WSL_ORCAD_HOST)
const child = spawn(node, args, {
  env: { ...env, SSH_CONNECTION: process.env.SSH_CONNECTION },
  cwd,
  stdio: ['ignore', 'inherit', 'inherit']
})
if (server) {
  let stopping = false
  function stop() {
    if (stopping || child.exitCode !== null || child.signalCode !== null) return
    stopping = true
    child.kill()
    setTimeout(() => child.kill('SIGKILL'), 15000).unref()
  }
  lines.once('line', (line) => {
    if (line === 'stop') stop()
  })
  lines.once('close', stop)
  process.once('SIGHUP', stop)
}
child.once('exit', (code) => {
  lines.close()
  process.exitCode = code ?? 1
})
