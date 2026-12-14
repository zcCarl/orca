import { writeFileSync } from 'node:fs'
import { isMainThread } from 'node:worker_threads'
import { finishNetworkAudit } from './verify-network-guard.mjs'

if (isMainThread) {
  const target = process.env.PRIVATE_TEST_CLI_AUDIT
  if (!target) throw new Error('Missing CLI audit destination')
  process.once('exit', () => {
    writeFileSync(target, JSON.stringify(finishNetworkAudit()), { flag: 'wx', mode: 0o600 })
  })
}
