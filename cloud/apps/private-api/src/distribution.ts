import { createHash, verify } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { z } from 'zod'
import type { Context } from 'hono'
import { html } from 'hono/html'
import { audit, digest, locked, one, requireThat, type App, type Service } from './core.js'

export const distributionSchema = [
  `CREATE TABLE IF NOT EXISTS release_history(revision BIGINT PRIMARY KEY,hash TEXT NOT NULL,created BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS release_tags(tag TEXT PRIMARY KEY,hash TEXT NOT NULL)`
]
const positive = z.number().int().positive()
const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,175}$/)
const asset = z.strictObject({
  name,
  size: positive.max(8 * 1024 ** 3),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sha512: z.string().length(88)
})
const entry = z.strictObject({
  tag: name,
  version: name,
  channel: z.enum(['stable', 'rc', 'hourly', 'adhoc', 'android', 'ios', 'resources']),
  publishedAt: positive,
  files: z.array(asset).max(250),
  store: z
    .string()
    .regex(/^https:\/\/(?:apps|testflight)\.apple\.com\/[\w/-]+$/)
    .optional()
})
const schema = z.strictObject({
  schema: z.literal(1),
  instanceId: name,
  mobileId: name,
  revision: positive,
  expiresAt: positive,
  origin: z.string(),
  releases: z.array(entry).min(1).max(500)
})
type Asset = z.infer<typeof asset>
type Entry = z.infer<typeof entry>
type ReleaseSet = { directory: string; raw: string; document: z.infer<typeof schema> }
async function validateFile(directory: string, file: Asset) {
  const path = join(directory, 'objects', file.sha256)
  const stat = await lstat(path)
  requireThat(stat.isFile() && stat.size === file.size, 503, 'release_size_mismatch')
  const hash = createHash('sha256'),
    wide = createHash('sha512')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
    wide.update(chunk)
  }
  requireThat(
    hash.digest('hex') === file.sha256 && wide.digest('base64') === file.sha512,
    503,
    'release_digest_mismatch'
  )
}
export async function loadDistribution(
  s: Pick<Service, 'db' | 'instance' | 'origins'>,
  directory: string,
  key: string
): Promise<ReleaseSet | undefined> {
  const path = join(directory, 'active.json')
  if (!existsSync(path)) return undefined
  const stat = await lstat(path)
  requireThat(
    stat.isFile() &&
      stat.size <= 2 * 1024 * 1024 &&
      (await lstat(join(directory, 'objects'))).isDirectory(),
    503,
    'invalid_release_index'
  )
  const raw = await readFile(path, 'utf8')
  const { payload, signature } = z
    .strictObject({ payload: z.string(), signature: z.string() })
    .parse(JSON.parse(raw))
  const bytes = Buffer.from(payload, 'base64url')
  requireThat(
    verify(null, bytes, key, Buffer.from(signature, 'base64url')),
    503,
    'invalid_release_signature'
  )
  const document = schema.parse(JSON.parse(bytes.toString()))
  requireThat(
    document.instanceId === s.instance && document.origin === s.origins.distribution,
    503,
    'wrong_release_instance'
  )
  const { revision, releases } = document
  const seen = new Set<string>()
  for (const release of releases) {
    requireThat(
      !seen.has(release.tag) &&
        new Set(release.files.map((f) => f.name)).size === release.files.length,
      503,
      'duplicate_release'
    )
    seen.add(release.tag)
    for (const file of release.files) await validateFile(directory, file)
  }
  await locked(s.db, async (tx) => {
    const prev = await one(
      tx,
      'SELECT revision,hash FROM release_history ORDER BY revision DESC LIMIT 1'
    )
    const hash = digest(bytes)
    requireThat(
      !prev ||
        revision > Number(prev.revision) ||
        (revision === Number(prev.revision) && hash === prev.hash),
      503,
      'release_rollback'
    )
    if (prev?.hash === hash) return
    for (const release of releases) {
      const fingerprint = digest(JSON.stringify(release))
      const tag = await one(tx, 'SELECT hash FROM release_tags WHERE tag=?', release.tag)
      requireThat(!tag || tag.hash === fingerprint, 503, 'immutable_release')
      if (!tag)
        await tx.query('INSERT INTO release_tags(tag,hash) VALUES(?,?)', [release.tag, fingerprint])
    }
    await tx.query('INSERT INTO release_history(revision,hash,created) VALUES(?,?,?)', [
      revision,
      hash,
      Date.now()
    ])
    await audit(tx, 'offline_signer', 'release_verified', String(revision))
  })
  return { directory, raw, document }
}
function latest(releases: Entry[], channel: string) {
  return releases
    .filter((r) => r.channel === channel)
    .sort((a, b) => b.publishedAt - a.publishedAt)[0]
}
const mime: Record<string, string> = {
  json: 'application/json',
  yml: 'text/plain',
  txt: 'text/plain',
  md: 'text/plain',
  apk: 'application/vnd.android.package-archive',
  webp: 'image/webp',
  png: 'image/png',
  mp4: 'video/mp4',
  webm: 'video/webm'
}
function sendFile(c: Context, set: ReleaseSet, file?: Asset) {
  requireThat(file, 404, 'asset_unavailable')
  const { size, name, sha256 } = file
  const range = c.req.header('range')
  let start = 0,
    end = size - 1
  if (range) {
    const pair = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (pair?.[1]) {
      start = Number(pair[1])
      if (pair[2]) end = Math.min(end, Number(pair[2]))
    } else if (pair?.[2]) start = Math.max(0, size - Number(pair[2]))
    else start = size
    if (start > end) return c.body(null, 416, { 'content-range': 'bytes */' + size })
    c.header('content-range', `bytes ${start}-${end}/${size}`)
  }
  const content = mime[name.split('.').pop()!] ?? 'application/octet-stream'
  c.header('content-type', content.startsWith('text/') ? content + '; charset=utf-8' : content)
  c.header('accept-ranges', 'bytes')
  c.header('etag', '"' + sha256 + '"')
  c.header('content-length', String(end - start + 1))
  if (content === 'application/octet-stream' || name.endsWith('.apk'))
    c.header('content-disposition', `attachment; filename="${name}"`)
  const stream =
    c.req.method === 'HEAD'
      ? null
      : (Readable.toWeb(
          createReadStream(join(set.directory, 'objects', sha256), { start, end })
        ) as ReadableStream<Uint8Array>)
  return stream ? c.body(stream, range ? 206 : 200) : c.body(null, range ? 206 : 200)
}
export function distributionPath(path: string) {
  return /^\/(?:v1\/releases|releases|download|docs|privacy|support|changelog|announcements|plugins)(?:\/|$)/.test(
    path
  )
}
export function distributionRoutes(app: App, s: Service) {
  function active() {
    requireThat(
      s.distributionState !== 'loading' && s.distributionState !== 'invalid',
      503,
      'distribution_unavailable'
    )
    const set = s.distribution
    requireThat(set, 404, 'distribution_unconfigured')
    requireThat(set.document.expiresAt > Date.now(), 503, 'release_index_expired')
    return set
  }
  app.get('/v1/releases/index.json', (c) =>
    c.body(active().raw, 200, { 'content-type': 'application/json' })
  )
  app.get('/releases/:tag/:name', (c) => {
    const set = active(),
      tag = c.req.param('tag'),
      file = c.req.param('name')
    const release =
      tag === 'stable'
        ? latest(set.document.releases, 'stable')
        : set.document.releases.find((r) => r.tag === tag)
    return sendFile(
      c,
      set,
      release?.files.find((f) => f.name === file)
    )
  })
  app.get('/download/:platform', (c) => {
    const set = active(),
      platform = c.req.param('platform')
    requireThat(['android', 'ios'].includes(platform), 404, 'unknown_platform')
    const release = latest(set.document.releases, platform)
    if (platform === 'ios' && release?.store) return c.redirect(release.store, 302)
    return sendFile(
      c,
      set,
      release?.files.find((f) => f.name.endsWith('.apk'))
    )
  })
  for (const route of [
    '/docs',
    '/docs/*',
    '/privacy',
    '/support',
    '/changelog',
    '/announcements',
    '/plugins',
    '/plugins/:page'
  ])
    app.get(route, (c) => {
      const set = active(),
        release = latest(set.document.releases, 'resources')
      const file = c.req.path.startsWith('/plugins/')
        ? c.req.param('page')
        : c.req.path.slice(1).replaceAll('/', '-') + '.md'
      return sendFile(
        c,
        set,
        release?.files.find((f) => f.name === file)
      )
    })
  app.get('/releases/:tag?', (c) => {
    const tag = c.req.param('tag')
    const rows = active().document.releases.filter((r) => !tag || tag === r.tag)
    requireThat(rows.length, 404, 'release_not_found')
    return c.html(
      html`<!doctype html>
        <html lang="zh-CN">
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>Orca Private</title>
          <h1>Orca Private</h1>
          ${rows.map(
            (r) =>
              html`<h2>${r.channel} · ${r.version}</h2>
                <ul>
                  ${r.files.map((f) => html`<li><a href="/releases/${r.tag}/${f.name}">${f.name}</a> · ${f.size} B · SHA256 <code>${f.sha256}</code></li>`)}
                </ul>
                ${r.store ? html`<a href="${r.store}">iOS</a>` : ''}`
          )}
        </html>`
    )
  })
}
