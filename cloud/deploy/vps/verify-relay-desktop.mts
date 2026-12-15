import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setAppEnvironment } from '../../../src/shared/app-lifecycle/app-environment.ts'
import { RuntimeFileReads } from '../../../src/main/runtime/files/file-reads.ts'
import { RpcDispatcher } from '../../../src/main/runtime/rpc/dispatcher.ts'
import { STATUS_METHODS } from '../../../src/main/runtime/rpc/methods/host-management/status.ts'
import { HOST_CAPABILITY_METHODS } from '../../../src/main/runtime/rpc/methods/host-management/host-capabilities.ts'
import { FILE_METHODS } from '../../../src/main/runtime/rpc/methods/files/files.ts'
import { MOBILE_RPC_METHOD_ROUTES } from '../../../src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts'

export async function relayDesktop(folder) {
  const profile = join(folder, 'profile')
  await mkdir(profile)
  setAppEnvironment({
    isPackaged: () => true,
    getAppPath: () => folder,
    getVersion: () => '1.4.214',
    getAppMetrics: () => [],
    onWillQuit: () => assert.fail('Unexpected application shutdown hook'),
    exit: () => assert.fail('Unexpected application exit'),
    getPath: (name) => {
      assert.equal(name, 'userData')
      return profile
    }
  })
  const runtimeId = 'synthetic-' + randomUUID()
  const worktree = { id: 'synthetic-folder', path: join(folder, 'workspace') }
  await mkdir(worktree.path)
  const relativePath = 'relay.md'
  const repo = { id: 'synthetic-repo', path: worktree.path, kind: 'folder' }
  const store = { getRepos: () => [repo], getWorktrees: () => [worktree], getSettings: () => ({}) }
  const files = new RuntimeFileReads({
    requireStore: () => store,
    async resolveRuntimeFileTarget(selector) {
      assert.equal(selector, worktree.id)
      return { worktree, repo, executionHostId: 'local' }
    }
  })
  const names = ['status.get', 'host.platform', 'files.read']
  const methods = [...STATUS_METHODS, ...HOST_CAPABILITY_METHODS, ...FILE_METHODS].filter((m) =>
    names.includes(m.name)
  )
  assert.equal(methods.length, names.length)
  for (const name of names) assert(MOBILE_RPC_METHOD_ROUTES.has(name))
  const dispatcher = new RpcDispatcher({
    methods,
    runtime: {
      getRuntimeId: () => runtimeId,
      getGraphStatus: () => 'ready',
      readMobileFile: files.readMobileFile.bind(files)
    }
  })
  let completed = 0
  return {
    runtimeId,
    dispatch(socket, req, reply) {
      assert(names.includes(req.method))
      void dispatcher.dispatchStreaming(req, (text) => reply(text, req.method), {
        pairedDeviceId: socket.device.deviceId,
        connectionId: socket.connectionId,
        clientKind: 'mobile',
        clientCapabilities: socket.clientCapabilities
      })
    },
    async check(call) {
      const content = `synthetic ${randomUUID()} 联机验收\n`
      await writeFile(join(worktree.path, relativePath), content)
      assert.deepEqual(await call('status.get', { probe: true }), {
        runtimeId,
        graphStatus: 'ready'
      })
      assert.deepEqual(await call('host.platform', {}), { platform: process.platform })
      const expected = { worktree: worktree.id, relativePath }
      const result = await call('files.read', expected)
      assert.deepEqual(result, {
        ...expected,
        content,
        byteLength: Buffer.byteLength(content),
        truncated: false
      })
      completed++
    },
    exchanges: () => completed
  }
}
