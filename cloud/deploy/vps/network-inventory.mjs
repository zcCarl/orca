import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { officialHost, officialRepository } from './network-targets.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const registry = new URL('./network-inventory.json', import.meta.url)
const policies = JSON.parse(readFileSync(new URL('./network-policies.json', import.meta.url)))
const scope =
  /^(?:src|mobile|config|native|resources|Casks|skills|skill-guides|skill-stubs|cloud\/(?:apps\/(?:private-[^/]+|relay|push)|deploy\/(?:vps|client)|packages))\/|^[^/]+$/
const source =
  /(?:\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|html|css|swift|kt|java|rb|podspec|rs|go|cpp|c|mm?|h|sh|bash|ps1|cmd|bat|nsh|nsi|plist|xml|toml|gradle|properties|dockerfile|cjs|mjs|env|example)|(?:^|\/)(?:Dockerfile|Caddyfile|Podfile|SKILL.md))$/i
const ignored =
  /(?:^|\/)(?:__tests__|__fixtures__|tests?|fixtures|node_modules|dist|coverage|test-utils|__mocks__)\/|\.(?:test|spec|fixture|test-fixture|stories)\.|(?:^|\/)(?:pnpm-lock.yaml|package-lock.json)$|^cloud\/deploy\/vps\/(?:verify-|network-)/

const signatures = {
  http: /\b(?:fetch|fetchImpl|mainSessionFetch|fetchWithTimeout|openExternal|loadURL|openURL|sendBeacon|downloadURL|XMLHttpRequest|EventSource|WebSocket|WebSocketStream|URLSession|OkHttpClient|HttpClient)\s*(?:<[^>]+>)?\s*\(|\b(?:https?|net|tls|undici|axios|got)\.(?:get|post|put|delete|request|connect|fetch|createConnection)\s*\(/,
  ingress:
    /^\s*(?:ports\s*:|-(?:\s+['"]?(?:[0-9.:]+|\$\{[^}]+\}):|\s+target:)|(?:published|host_ip)\s*:|network_mode\s*:|reverse_proxy\s+|@\w+\s+path\s+|(?:handle|header_up|header_down|import)\s+|(?:PRIVATE_(?:SITE_SCHEME|EDGE_BIND|EDGE_SOURCE|SOCKET_DIR|PROXY_GID|EDGE_MODE))\s*[:=]|\{\$PRIVATE_SITE_SCHEME\})/,
  resolver:
    /(?:(?:from\s*|\b(?:require|import)\s*\(\s*|\bimport\s+)['"](?:node:)?dns(?:\/promises)?['"]|\b(?:dnsLookup|dns\.(?:lookup(?:Service)?|resolve\w*|reverse)|lookup\s*(?=\(\s*hostname))\s*\()/,
  datagram:
    /(?:['"](?:node:)?dgram['"]|\bdgram\.createSocket\s*\(|\b(?:UDPSocket|DatagramSocket)\s*\(|\bSOCK_DGRAM\b|\b(?:socket|udp)\.send(?:to)?\s*\([^)]*,\s*\d+,\s*['"])/,
  transport: /\bLark\.WSClient\s*\(|\bclient\.connect\s*\(|\/usr\/bin\/ssh(?:\s|['"])/,
  installer:
    /\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer|git\s+(?:clone|fetch|ls-remote))\s+|['"](?:clone|ls-remote)['"]\s*,/i,
  url: /(?:https?|wss?|git\+https|ssh):\/\/[a-z0-9$[{]|\bgit@github\.com:/i,
  protocol:
    /\b(?:setAsDefaultProtocolClient|registerSchemesAsPrivileged|CFBundleURLSchemes|android:scheme|LSApplicationQueriesSchemes)\b|["'](?:scheme|protocols|googleServicesFile|bundleIdentifier|project_id)["']\s*:/,
  cloud:
    /\b(?:privateOrigins|privateCloud\??\.origins|projectReports|privateReleaseUrl|ORCA_[A-Z0-9_]+_(?:URL|ORIGIN|ENDPOINT))\b/,
  catalog:
    /\b(?:orca-marketplace|orca-catalog|orca-plugin)\.json\b|\bonorca-cloud\b|github\.com\/apps\/orca-ide/i
}

const candidate = new RegExp(
  [
    ...Object.values(signatures)
      .filter((pattern) => pattern !== signatures.ingress)
      .map((pattern) => pattern.source),
    'orca\\.dev',
    'stablyai[/:]'
  ].join('|'),
  'i'
)

const ingressFile = /(?:\.ya?ml|(?:^|\/)(?:Caddyfile|\.env\.example))$/i

function kinds(line, ingress) {
  const result = []
  for (const [kind, pattern] of Object.entries(signatures)) {
    if ((kind !== 'ingress' || ingress) && pattern.test(line)) {
      result.push(kind)
    }
  }
  for (const [host] of line.matchAll(/\b(?:[a-z0-9-]+\.)*(?:onorca|orca)\.dev\b/gi)) {
    if (officialHost(host)) {
      result.push('upstream-host')
    }
  }
  for (const [, repo] of line.toLowerCase().matchAll(/\bstablyai[/:]([\w-]+)/g)) {
    if (officialRepository('stablyai', repo)) {
      result.push('upstream-repo')
    }
  }
  return result
}

function inventory() {
  const names = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    {
      cwd: root,
      windowsHide: true,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    }
  )
    .split('\0')
    .sort()
  const result = new Map()
  for (const name of names) {
    if (!scope.test(name) || !source.test(name) || ignored.test(name)) {
      continue
    }
    const file = join(root, name)
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
      continue
    }
    const content = readFileSync(file, 'utf8')
    const ingress = ingressFile.test(name)
    if (!ingress && !candidate.test(content)) {
      continue
    }
    const lines = content.split(/\r?\n/)
    const found = new Set()
    const hash = createHash('sha256')
    const positions = []
    for (const [index, raw] of lines.entries()) {
      const line = raw.trim()
      if (!line || /^(?:\/\/|\/\*|\* |# )/.test(line) || (!ingress && !candidate.test(line))) {
        continue
      }
      const matches = kinds(line, ingress)
      if (!matches.length) {
        continue
      }
      for (const kind of matches) {
        found.add(kind)
      }
      hash.update(`${line}\n`)
      positions.push(index + 1)
    }
    if (!found.size) {
      continue
    }
    const evidence = [positions.length, [...found].sort().join(','), hash.digest('hex')].join(' ')
    result.set(name, { evidence, positions })
  }
  return result
}

for (const [id, rule] of Object.entries(policies)) {
  for (const key of ['purpose', 'source', 'trigger', 'replacement']) {
    if (typeof rule[key] !== 'string' || !rule[key].trim()) {
      throw new Error(`Incomplete ${id}: ${key}`)
    }
  }
}
const actual = inventory()
if (!actual.size) {
  throw new Error('No network entry points examined')
}
const saved = existsSync(registry) ? JSON.parse(readFileSync(registry)) : {}
const proposals = {}
let failures = 0
for (const [name, { evidence, positions }] of actual) {
  const policy = saved[name]?.split(' ')[0]
  const entry = `${policy ?? 'UNREVIEWED'} ${evidence}`
  if (Object.hasOwn(policies, policy) && saved[name] === entry) {
    continue
  }
  proposals[name] = entry
  if (process.argv[2] !== '--propose') {
    console.error(`Review ${name}:${positions.join(',')}`)
  }
  failures++
}
for (const name of Object.keys(saved)) {
  if (actual.has(name)) {
    continue
  }
  console.error(`Remove stale network entry: ${name}`)
  failures++
}
if (process.argv[2] === '--propose') {
  console.log(JSON.stringify(proposals, null, 2))
} else if (failures) {
  throw new Error(`${failures} unregistered, changed or stale network entries`)
} else {
  console.log(
    `OK: ${actual.size} registered files / ${Object.keys(policies).length} network policies`
  )
}
