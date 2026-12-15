import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { sign } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { compileInstance } from './client.mjs'

// Run offline. Never mount the configuration signer in a network service.
export function signUpdate(dir, key, pin, appId, options, out) {
  const base = compileInstance(dir, pin, appId, { allowExpired: true })
  const { revision, expiresAt, alternates, origins = {} } = options
  if (
    !Number.isSafeInteger(revision) ||
    revision <= base.revision ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= Date.now()
  )
    throw new Error('Require increasing revision and future expiry (Unix ms)')
  const initial = JSON.parse(Buffer.from(base.bundle.payload, 'base64url').toString())
  if (options.projectReports !== undefined) {
    if (base.revision !== 1) throw new Error('Pin project reports before the first private build')
    initial.projectReports = options.projectReports
  }
  if (alternates) {
    if (base.revision !== 1 || Object.keys(origins).length)
      throw new Error('Set alternates before distributing the first build')
    initial.alternates = alternates
  }
  for (const [name, url] of Object.entries(origins)) {
    if (!['relay', 'connector', 'push'].includes(name) || !base.alternates[name]?.includes(url))
      throw new Error('Not a pinned alternate')
    initial.alternates[name] = base.alternates[name].map((x) =>
      x === url ? base.origins[name] : x
    )
    initial.origins[name] = url
  }
  const bytes = Buffer.from(JSON.stringify({ ...initial, revision, expiresAt }))
  const envelope = {
    payload: bytes.toString('base64url'),
    signature: sign(null, bytes, readFileSync(key)).toString('base64url')
  }
  const config = compileInstance(dir, pin, appId, { envelope })
  mkdirSync(out, { mode: 0o700 })
  for (const name of ['config.pub', 'release.pub'])
    writeFileSync(join(out, name), readFileSync(join(dir, name)), { flag: 'wx' })
  writeFileSync(join(out, 'instance.json'), JSON.stringify(envelope), { flag: 'wx' })
  return config
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , dir, key, pin, appId, options, out] = process.argv
  if (!out)
    throw new Error(
      'node sign-instance.mjs <previous-public> <offline/config.key> <fingerprint> <app.id> <changes.json> <new-public>'
    )
  const result = signUpdate(dir, key, pin, appId, JSON.parse(readFileSync(options, 'utf8')), out)
  console.log('Verified configuration revision', result.revision)
}
