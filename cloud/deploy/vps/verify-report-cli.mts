import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { buildCli } from '../../../config/scripts/cli-build/build-cli.mjs'
import { OrcaRuntimeRpcServer } from '../../../src/main/runtime/rpc/server/runtime-rpc.ts'

const run = promisify(execFile)
const checkout = fileURLToPath(new URL('../../../', import.meta.url))

export async function verifyReportCli(client, dir, service) {
  assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
  const root = join(checkout, 'out')
  await mkdir(root, { recursive: true })
  const outDir = await mkdtemp(join(root, 'private-report-cli-'))
  const runtimeId = randomUUID()
  const startedAt = Date.now()
  let server
  try {
    assert.equal(basename(dir), client.privateFolder)
    server = new OrcaRuntimeRpcServer({
      userDataPath: dir,
      runtime: {
        getRuntimeId: () => runtimeId,
        getStartedAt: () => startedAt,
        configureNotificationDismissalStore(path) {
          assert.equal(path, dir)
        },
        onBotsWritten() {}
      },
      enableWebSocket: false,
      methods: client.PROJECT_RUNTIME_METHODS
    })
    await buildCli({ root: checkout, outDir })
    const deployment = join(outDir, 'shared', 'private-cloud', 'deployment.json')
    assert.equal(JSON.parse(await readFile(deployment, 'utf8')).kind, 'upstream')
    await writeFile(deployment, JSON.stringify(client.pinnedInstance))
    await server.start()
    const audit = join(outDir, 'cli-egress.json')
    const args = [
      '--import',
      new URL('./verify-cli-egress.mjs', import.meta.url).href,
      join(outDir, 'cli', 'index.js'),
      'project',
      'report',
      '--environment',
      'local',
      '--project',
      service.projectId,
      '--service',
      service.serviceId,
      '--principal-kind',
      service.principalKind,
      '--principal-id',
      service.principalId,
      '--json'
    ]
    const { stdout } = await run(process.execPath, args, {
      cwd: dir,
      windowsHide: true,
      timeout: 25000,
      maxBuffer: 65536,
      env: {
        SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH,
        HOME: dir,
        USERPROFILE: dir,
        APPDATA: dir,
        LOCALAPPDATA: dir,
        XDG_CONFIG_HOME: dir,
        TEMP: dir,
        TMP: dir,
        TMPDIR: dir,
        ORCA_BACKGROUND_LAUNCH: '1',
        PRIVATE_TEST_CLI_AUDIT: audit,
        ORCA_USER_DATA_PATH: dir
      }
    }).catch((error) => {
      let reason = 'no structured response'
      try {
        reason = JSON.parse(error.stdout).error.code
      } catch {}
      throw new Error(`Project CLI failed: ${error.code} ${reason}`)
    })
    const { ipc, ...network } = JSON.parse(await readFile(audit, 'utf8'))
    assert.ok(Number.isSafeInteger(ipc) && ipc > 0, 'No CLI IPC observations')
    assert.deepEqual(network, {
      local: 0,
      official: 0,
      external: 0,
      unknown: 0,
      dns: { local: 0, official: 0, external: 0, unknown: 0 },
      udp: { local: 0, official: 0, external: 0, unknown: 0 },
      requests: 0,
      officialRequests: 0,
      unknownRequests: 0
    })
    console.log(
      `OK: CLI process / ${ipc} local IPC / zero Node TCP, explicit DNS, UDP and Undici attempts`
    )
    const reply = JSON.parse(stdout)
    assert.equal(reply._meta?.runtimeId, runtimeId)
    assert.equal(reply.ok, true)
    console.log(
      'OK: private CLI subprocess / isolated runtime metadata / local transport and request admission / project.report'
    )
    return reply
  } finally {
    try {
      await server?.stop()
    } finally {
      assert.equal(dirname(resolve(outDir)), resolve(root))
      assert.ok(basename(outDir).startsWith('private-report-cli-'))
      await rm(outDir, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
