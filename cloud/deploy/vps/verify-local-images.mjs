import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const [project, tag, idsFile, idsPin, postgresPin, caddyPin, ...extra] = process.argv.slice(2)
const hex = /^[a-f0-9]{64}$/
const local = 'unix:///var/run/docker.sock'
if (
  process.platform !== 'linux' ||
  process.arch !== 'x64' ||
  process.env.DOCKER_HOST !== local ||
  process.env.DOCKER_CONTEXT ||
  process.env.DOCKER_TLS_VERIFY ||
  process.env.DOCKER_CERT_PATH
) {
  throw new Error('Use an approved local Linux x64 Docker socket, not a remote context')
}
if (
  !/^orca-private-[0-9a-f]{20}$/.test(project) ||
  !/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(tag) ||
  tag === 'local' ||
  ![idsPin, postgresPin, caddyPin].every((x) => hex.test(x)) ||
  extra.length
) {
  throw new Error(
    'Expected project, tag, ids file and independent SHA256 pins for ids, Postgres and Caddy'
  )
}
const ids = readFileSync(idsFile)
if (createHash('sha256').update(ids).digest('hex') !== idsPin) {
  throw new Error('Untrusted image list')
}
const roles = new Set(['api', 'relay', 'catalog', 'push'])
const references = []
for (const line of ids.toString('utf8').trimEnd().split(/\r?\n/)) {
  const [role, index, config, ...rest] = line.split(' ')
  if (
    !roles.delete(role) ||
    ![index, config].every((id) => /^sha256:[a-f0-9]{64}$/.test(id)) ||
    rest.length
  ) {
    throw new Error('Invalid service image list')
  }
  references.push({ role, ref: `${project}-${role}:${tag}`, ids: [index, config] })
}
if (roles.size) {
  throw new Error('Missing service image')
}
references.push(
  { role: 'postgres', ref: `postgres:18-alpine@sha256:${postgresPin}`, pin: postgresPin },
  { role: 'caddy', ref: `caddy:2-alpine@sha256:${caddyPin}`, pin: caddyPin }
)

for (const image of references) {
  let metadata
  try {
    // Inspect only; never log the full config, create containers or fetch a missing image.
    const data = execFileSync(
      'docker',
      [
        '--host',
        local,
        'image',
        'inspect',
        '--format',
        '{{.Id}} {{.Os}}/{{.Architecture}} {{json .RepoDigests}}',
        image.ref
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 15000,
        windowsHide: true
      }
    ).trim()
    const [id, platform, ...digests] = data.split(' ')
    metadata = { id, platform, digests: JSON.parse(digests.join(' ')) }
  } catch {
    throw new Error(`Cannot inspect local ${image.role}; stop before Compose`)
  }
  const { id, platform, digests } = metadata
  const match = image.ids
    ? image.ids.includes(id)
    : Array.isArray(digests) &&
      digests.some((d) =>
        [
          `${image.role}@sha256:${image.pin}`,
          `docker.io/library/${image.role}@sha256:${image.pin}`
        ].includes(d)
      )
  if (!match || platform !== 'linux/amd64') {
    throw new Error(`Incorrect ${image.role} identity or platform`)
  }
  console.log(`OK: ${image.role} locally present / linux amd64 / pinned identity`)
}
console.log('OK: six local image references; no pull, build, load or container start')
