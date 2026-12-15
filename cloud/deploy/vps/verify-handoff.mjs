import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const [record, pin, ...extra] = process.argv.slice(2)
const digest = /^[0-9a-f]{64}$/
if (!/^network-acceptance-[0-9]+\.json$/.test(record) || !digest.test(pin) || extra.length) {
  throw new Error('Usage: node verify-handoff.mjs network-acceptance-N.json <trusted-sha256>')
}

function localFile(name) {
  const parts = name.split('/')
  if (!['dist', 'docs', 'deploy'].includes(parts[0]) || parts.length < 2) {
    throw new Error('Outside handoff scope')
  }
  let current = root
  for (const [i, part] of parts.entries()) {
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(part) || part.endsWith('.')) {
      throw new Error('Invalid handoff path')
    }
    current = join(current, part)
    const stat = lstatSync(current)
    if (!(i === parts.length - 1 ? stat.isFile() : stat.isDirectory())) {
      throw new Error('Require regular files and directories, no links')
    }
  }
  return current
}

const bytes = readFileSync(localFile(`dist/${record}`))
if (createHash('sha256').update(bytes).digest('hex') !== pin) {
  throw new Error('Handoff record differs from independent digest')
}
const report = JSON.parse(bytes)
if (
  report.schema !== 1 ||
  report.releaseApproved !== false ||
  !report.sha256 ||
  Array.isArray(report.sha256) ||
  typeof report.sha256 !== 'object' ||
  !Object.keys(report.sha256).length
) {
  throw new Error('Expected a local-only evidence index')
}
let verified = 0
for (const [name, expected] of Object.entries(report.sha256)) {
  if (!digest.test(expected)) {
    throw new Error('Invalid file digest')
  }
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(localFile(name))) {
    hash.update(chunk)
  }
  if (hash.digest('hex') !== expected) {
    throw new Error(`Handoff mismatch: ${name}`)
  }
  verified++
}
console.log(`OK: pinned record and ${verified} files; local integrity only, not release approval`)
