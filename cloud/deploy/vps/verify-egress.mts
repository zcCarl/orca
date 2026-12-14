import assert from 'node:assert/strict'
import { checkNetworkAudit, finishNetworkAudit } from './verify-network-guard.mjs'

try {
  await import('./verify-instance.mjs')
  await import('./verify-local.mts')
  await import('./verify-catalog.mjs')
  await import('./verify-console.mjs')
} finally {
  const report = finishNetworkAudit()
  console.log('Parent Node TCP attempts and Undici request count:', JSON.stringify(report))
  checkNetworkAudit(report)
  assert(report.requests > 0, 'No parent HTTP observations')
}
