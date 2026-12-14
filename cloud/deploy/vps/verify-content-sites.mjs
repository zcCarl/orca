import assert from 'node:assert/strict'
import { parse } from 'tldts'
import { officialHost } from './network-targets.mjs'

// Read-only build-host check before init; private PSL entries are not separate registrations.
function registration(host) {
  if (
    !/^(?=.{1,180}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
    officialHost(host) ||
    !URL.canParse(`https://${host}`) ||
    new URL(`https://${host}`).hostname !== host
  ) {
    throw new Error('Require a canonical DNS name accepted by the private installer')
  }
  const result = parse(host, { allowPrivateDomains: false, extractHostname: false })
  if (!result.isIcann || !result.domain || parse(host, { allowPrivateDomains: true }).isPrivate) {
    throw new Error('Unknown or shared suffix; require independent registration review')
  }
  return result.domain
}

function verify(base, content) {
  if (registration(base) === registration(content)) {
    throw new Error('Content must be under a different registered domain')
  }
}

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--self-check') {
  verify('orca.example.com', 'files.example.net')
  assert.throws(() => verify('orca.example.com', 'files.example.com'), /different registered/)
  assert.throws(() => verify('orca.example.co.uk', 'files.example.co.uk'), /different registered/)
  assert.throws(() => verify('orca.example.com', 'files.github.io'), /shared suffix/)
  assert.throws(() => verify('orca.example.com', 'files.example.invalid'), /Unknown/)
  assert.throws(() => verify('orca.example.com', '192.0.2.17'), /canonical/)
  console.log(
    'OK: separate registration, siblings, multi-label suffix, private suffix, unknown and IP'
  )
} else if (args.length === 2) {
  verify(...args)
  console.log(
    'OK: distinct registration boundaries only; verify control, continuity, DNS and TLS separately'
  )
} else {
  throw new Error('Usage: verify-content-sites.mjs <private-domain> <content-host> | --self-check')
}
