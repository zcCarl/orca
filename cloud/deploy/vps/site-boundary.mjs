import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { domainToASCII } from 'node:url'

const require = createRequire(import.meta.url)
const parser = existsSync(new URL('./pack.mjs', import.meta.url))
  ? 'tldts'
  : './dist/site-parser.cjs'
const reserved = (name) => /\.(?:test|invalid)$/.test(name)

function registration(name) {
  if (
    typeof name !== 'string' ||
    name.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(name) ||
    domainToASCII(name) !== name
  ) {
    throw new Error('Require a canonical DNS name')
  }
  if (reserved(name)) {
    return name.split('.').slice(-2).join('.')
  }
  const { parse } = require(parser)
  const site = parse(name, {
    extractHostname: false,
    allowPrivateDomains: true,
    detectSpecialUse: true
  })
  if (!site.domain || !site.isIcann || site.isPrivate || site.isSpecialUse) {
    throw new Error(
      'Require a recognized independent registration; shared and special suffixes excluded'
    )
  }
  return site.domain
}

export function checkContentBoundary(base, content) {
  if (registration(base) === registration(content)) {
    throw new Error('Content must be under a different registered domain')
  }
  if (reserved(base) !== reserved(content)) {
    throw new Error('Do not mix reserved fixtures and public sites')
  }
}

export function checkManifestBoundary(content, origins) {
  const names = [...origins]
    .filter((origin) => origin !== content)
    .map((origin) => new URL(origin).hostname)
  const host = new URL(content).hostname
  // Archived isolated build fixtures predate the separate content site and have no public hosts.
  if (reserved(host) && names.every(reserved)) {
    return
  }
  for (const name of new Set(names)) {
    checkContentBoundary(name, host)
  }
}
