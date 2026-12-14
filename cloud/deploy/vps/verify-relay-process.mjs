import { fork } from 'node:child_process'
import assert from 'node:assert/strict'
import { once } from 'node:events'

export async function startRelayProcess(env, cleanups) {
  assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
  const child = fork(new URL('./verify-relay-child.mjs', import.meta.url), [], {
    windowsHide: true,
    execArgv: [],
    silent: true,
    env: { ORCA_BACKGROUND_LAUNCH: '1', NODE_ENV: 'test', SystemRoot: process.env.SystemRoot }
  })
  child.stdout.resume()
  child.stderr.resume()
  const exited = once(child, 'exit')
  const waitForMessage = async () => {
    const [message] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(15000) }),
      exited.then(() => {
        throw new Error('Relay test child exited before IPC confirmation')
      })
    ])
    return message
  }
  let stopping
  const terminate = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited.catch(() => {})
  }
  async function shutdown() {
    try {
      const done = waitForMessage()
      child.send('stop')
      const { report } = await done
      const [code, signal] = await exited
      console.log('Relay child exited; TCP attempts and Undici requests:', JSON.stringify(report))
      assert.equal(code, 0)
      assert.equal(signal, null)
    } finally {
      await terminate()
    }
  }
  try {
    const ready = waitForMessage()
    child.send(env)
    const { pid, port, operatorPort } = await ready
    assert(Number.isInteger(operatorPort) && operatorPort > 0 && operatorPort <= 65535)
    assert.equal(pid, child.pid)
    assert.notEqual(pid, process.pid)
    assert(Number.isInteger(port) && port > 0 && port <= 65535)
    const endpoint = `http://127.0.0.1:${port}`
    const stopRelay = () => (stopping ??= shutdown())
    cleanups.push(stopRelay)
    return { endpoint, wsUrl: endpoint.replace('http:', 'ws:'), stopRelay, operatorPort }
  } catch (error) {
    await terminate()
    throw error
  }
}
