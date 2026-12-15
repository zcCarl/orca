import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { extract } from 'tar'
import { build } from 'esbuild'
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

export async function managedInstall(scratch, instance) {
  assert.ok(existsSync('/run/orca-test/isolated'))
  const outfile = join(scratch, 'manager.cjs')
  await build({
    platform: 'node',
    bundle: true,
    format: 'cjs',
    outfile,
    logLevel: 'silent',
    packages: 'external',
    stdin: {
      resolveDir: '/work/verify',
      contents: `
      export {materializeOrcadArtifact} from './src/main/orcad/artifact-slots/orcad-artifact-materializer'
      export {loadSsh2} from './src/main/ssh/authentication/ssh2-module-load'
      export {openSshExecChannel,openSshSftpChannel} from './src/main/ssh/connection/channels/ssh-connection-session-channels'
      export {uploadSshDirectory,writeSshFile} from './src/main/ssh/file-transfer/ssh-connection-file-transfers'
      export {spawnSystemSshCommand} from './src/main/ssh/system-transport/system-ssh-command'
      export {uploadDirectoryViaExecStdin,writeStringViaExecStdin} from './src/main/ssh/file-transfer/ssh-exec-stdin-file-transfer'
      export {resolveOrcadMachineHome} from './src/main/managed-server/install/orcad-remote-context'
      export {getRemoteHostPlatform} from './src/main/ssh/remote-host/ssh-remote-platform'
      export {installOrcadBundle} from './src/main/managed-server/install/orcad-remote-install'
      export {deployOrcad} from './src/main/managed-server/install/orcad-remote-deploy'
      export {execCommand} from './src/main/ssh/remote-exec/remote-exec-command'
      export {resolveOrcadRemoteContext} from './src/main/managed-server/install/orcad-remote-context'
      export {readLocalFullVersion,computeRemoteInstallDir} from './src/main/managed-server/install/remote-versioned-install'
      export {ORCAD_INSTALL_MODEL} from './src/main/managed-server/install/remote-install-model'
      export {orcadActivationPath} from './src/main/managed-server/activation/orcad-activation-record-store'
    `
    },
    plugins: [
      {
        name: 'private-host',
        setup(b) {
          b.onLoad({ filter: /private-cloud[\\/]deployment\.json$/ }, () => ({
            loader: 'json',
            contents: JSON.stringify(instance)
          }))
        }
      }
    ]
  })
  const app = createRequire(import.meta.url)(outfile)
  const configFile = join(scratch, 'client.conf')
  writeFileSync(
    configFile,
    'Host *\n  IdentityAgent none\n  UserKnownHostsFile /run/orca-test/known_hosts\n  StrictHostKeyChecking yes\n  ConnectTimeout 5\n',
    { mode: 0o600, flag: 'wx' }
  )
  const target = {
    id: 'fixture',
    label: 'Synthetic server',
    host: '127.0.0.1',
    port: 22446,
    username: 'ubuntu',
    identityFile: '/run/orca-test/client',
    identitiesOnly: true
  }
  const host = app.getRemoteHostPlatform('linux-x64')
  let transfers = 0
  const conn = {
    getTarget: () => target,
    getConnectGeneration: () => 1,
    usesSystemSshTransport: () => true,
    exec: async (command, opts) =>
      app.spawnSystemSshCommand(target, command, {
        ...opts,
        configFile,
        nonInteractive: true,
        disableControlMaster: true
      }),
    writeFile: (path, text, options) => app.writeStringViaExecStdin(conn, path, text, options),
    uploadDirectory: (dir, path, options) => {
      assert.ok(path.startsWith(`/home/ubuntu/.orca-private-${instance.namespace}-remote/`))
      transfers++
      return app.uploadDirectoryViaExecStdin(conn, dir, path, host, options)
    }
  }
  const cleanup = process.argv.includes('--sftp')
    ? await (await import('./verify-sftp.mjs')).connectSftp(app, target, conn, instance.namespace)
    : null
  try {
    return await install(app, conn, host, scratch, instance, () => cleanup?.count() ?? transfers)
  } finally {
    cleanup?.close()
  }
}

async function materializeTemplate(app, scratch, hash) {
  const file = '/work/verify/cloud/dist/template-test-08/template-x64.tgz'
  assert.equal(hash(file), '52b829c1b9b29419510b0e3b6ddf15a03d45bffe366e814bc2269a13a338bb8c')
  const cwd = join(scratch, 'desktop')
  mkdirSync(cwd)
  await extract({ file, cwd, strict: true })
  const options = { templateDir: join(cwd, 'orcad-template'), cacheRoot: join(cwd, 'cache') }
  const target = 'linux-x64-glibc'
  const dir = await app.materializeOrcadArtifact(target, options)
  assert.equal(await app.materializeOrcadArtifact(target, options), dir)
  const baseline = join(scratch, 'orcad')
  assert.equal(app.readLocalFullVersion(dir), app.readLocalFullVersion(baseline))
  for (const name of [
    'orcad-server.js',
    'out/cli/index.js',
    '.runtime-node',
    'out/mobile-web/manifest.json'
  ]) {
    assert.equal(hash(join(dir, name)), hash(join(baseline, name)), name)
  }
  console.log('OK: desktop template / materialized and reused glibc slot / matched Linux archive')
  return dir
}

async function install(app, conn, host, scratch, instance, transferCount) {
  const nodeArchive = join(scratch, 'node-v24.22.3-linux-x64.tar.gz')
  copyFileSync('/work/tools/node.tgz', nodeArchive)
  const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
  assert.equal(
    hash(nodeArchive),
    '061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2'
  )
  const localOrcadDir = process.argv.includes('--template')
    ? await materializeTemplate(app, scratch, hash)
    : join(scratch, 'orcad')
  const old = '/home/ubuntu/.orca-remote'
  mkdirSync(old)
  const sentinel = join(old, 'orcad-active.json')
  writeFileSync(sentinel, 'synthetic prior installation', { flag: 'wx' })
  const remote = await app.resolveOrcadMachineHome({ host, conn }, true)
  const prefix = `/home/ubuntu/.orca-private-${instance.namespace}-remote`
  assert.equal(app.orcadActivationPath(host, remote.orcadHome), join(prefix, 'orcad-active.json'))
  assert.equal(remote.userDataDir, `/home/ubuntu/.orca/orca-private-${instance.namespace}`)
  const version = app.readLocalFullVersion(localOrcadDir)
  const slot = app.computeRemoteInstallDir(app.ORCAD_INSTALL_MODEL, remote.orcadHome, version)
  assert.ok(slot.startsWith(`${prefix}/`))
  if (process.argv.includes('--activate')) {
    const context = await app.resolveOrcadRemoteContext(conn.getTarget(), conn)
    assert.equal(context.serverTarget, 'linux-x64-glibc')
    assert.equal(context.activationRecord.active, null)
    assert.equal(context.userDataDir, remote.userDataDir)
    assert.ok(!existsSync(remote.userDataDir))
    const archives = join(scratch, 'node', 'archives')
    mkdirSync(archives, { recursive: true })
    copyFileSync(nodeArchive, join(archives, 'node-v24.22.3-linux-x64.tar.gz'))
    const census = {
      liveSessions: 0,
      startedSinceActivation: 0,
      daemonProtocolVersion: null,
      inProcessSessions: 0,
      chatSessions: 0,
      liveRelays: 0
    }
    const args = {
      conn,
      host: context.host,
      target: context.serverTarget,
      remoteHome: context.remoteHome,
      localOrcadDir,
      runtimeCacheRoot: scratch,
      nodePath: 'node',
      userDataDir: remote.userDataDir,
      bindHost: '127.0.0.1',
      port: 0,
      appVersion: '1.4.214',
      census,
      censusRecord: context.activationRecord,
      recountCensus: async () => census,
      releaseIncumbentAdmission: async () => {}
    }
    const result = await app.deployOrcad(args)
    if (result.outcome !== 'installed-and-activated') {
      throw new Error(`Deployment refused ${result.code}`)
    }
    assert.equal(result.verdict.decision, 'activate')
    assert.equal(result.verdict.coverage, 'pty-spawn')
    assert.equal(result.fullVersion, version)
    assert.ok(transferCount() >= 2)
    const initial = transferCount()
    assert.equal((await app.deployOrcad(args)).outcome, 'already-active')
    assert.equal(transferCount(), initial)
    const after = await app.resolveOrcadRemoteContext(conn.getTarget(), conn)
    assert.equal(after.activationRecord.active, version)
    const status = JSON.parse(
      await app.execCommand(
        conn,
        `"$HOME/.orca/orca-private-${instance.namespace}/cli/bin/orca" status --json`
      )
    )
    assert.ok(status.ok && status.result.runtime.reachable)
    assert.equal(readFileSync(sentinel, 'utf8'), 'synthetic prior installation')
    console.log(
      `OK: production deployOrcad / target detection / fresh activation / ${
        result.verdict.coverage
      } / CLI reachable / already active / prior record unchanged`
    )
    return
  }
  const options = {
    conn,
    host,
    localOrcadDir,
    target: 'linux-x64-glibc',
    nodeRuntimeArchive: async () => nodeArchive
  }
  assert.equal(await app.installOrcadBundle(options, version, slot), 'uploaded')
  const initial = transferCount()
  assert.ok(initial >= 2)
  assert.equal(await app.installOrcadBundle(options, version, slot), 'reused')
  assert.equal(initial, transferCount())
  assert.equal(hash(join(slot, 'orcad-server.js')), hash(join(localOrcadDir, 'orcad-server.js')))
  const digest = readFileSync(join(slot, '.runtime-node'), 'utf8').trim()
  const node = join(prefix, 'runtimes', `node-${digest}`, 'bin/node')
  assert.equal(hash(node), digest)
  assert.equal(readFileSync(sentinel, 'utf8'), 'synthetic prior installation')
  console.log(
    'OK: production SSH manager / isolated root / Node and server uploaded / second install reused / old record preserved'
  )
  return { node, slot, userDataDir: remote.userDataDir }
}
