import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync, existsSync } from 'node:fs'

export async function connectSftp(app, target, conn, namespace) {
  assert.ok(existsSync('/run/orca-test/isolated'))
  assert.equal(target.host, '127.0.0.1')
  assert.equal(target.port, 22446)
  const known = readFileSync('/run/orca-test/known_hosts', 'utf8').split(' ')
  assert.equal(known[0], '[127.0.0.1]:22446')
  assert.equal(known[1], 'ssh-ed25519')
  const expected = Buffer.from(known[2], 'base64')
  const { Client } = app.loadSsh2()
  const client = new Client()
  const ready = once(client, 'ready')
  client.connect({
    host: target.host,
    port: target.port,
    username: 'ubuntu',
    privateKey: readFileSync('/run/orca-test/client'),
    hostVerifier: (key) => expected.equals(key),
    readyTimeout: 8000
  })
  await ready
  const lifetime = new AbortController()
  client.on('error', (error) => lifetime.abort(error))
  client.once('close', () => lifetime.abort())
  const host = {
    target,
    client: () => client,
    usesSystemSshTransport: () => false,
    isDisposed: () => lifetime.signal.aborted,
    isConnected: () => !lifetime.signal.aborted,
    systemOperationSignal: () => lifetime.signal,
    sftp: (signal) => app.openSshSftpChannel(host, signal)
  }
  let directories = 0
  let writes = 0
  Object.assign(conn, {
    usesSystemSshTransport: host.usesSystemSshTransport,
    exec: (cmd, options) => app.openSshExecChannel(host, cmd, options),
    async writeFile(path, text, options) {
      await app.writeSshFile(host, path, text, options)
      writes++
    },
    async uploadDirectory(dir, path, options) {
      assert.ok(path.startsWith(`/home/ubuntu/.orca-private-${namespace}-remote/`))
      await app.uploadSshDirectory(host, dir, path, options)
      directories++
    }
  })
  return {
    count: () => directories,
    close() {
      client.end()
      console.log(`SFTP completed directories=${directories} writes=${writes}`)
    }
  }
}
