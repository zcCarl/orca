import assert from 'node:assert/strict'
import { createHash, sign } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function checkPackagedSites(deploy, dir) {
  const load = (file) => import(pathToFileURL(join(deploy, file)))
  const { initialize } = await load('init.mjs')
  const { compileInstance } = await load('client.mjs')
  const rejected = join(dir, 'refused')
  const crossSite = /different registered domain/
  for (const [domain, content, expected] of [
    ['orca.fixture-primary-21.com', 'files.fixture-primary-21.com', crossSite],
    ['orca.example.co.uk', 'files.example.co.uk', crossSite],
    ['orca.fixture-primary-21.com', 'files.github.io', /independent registration/],
    ['orca.fixture-primary-21.com', 'files.blahunknown', /independent registration/],
    ['orca.fixture-primary-21.com', 'files.test', /mix reserved/],
    ['orca.fixture-primary-21.com', '192.0.2.17', /DNS names/],
    ['orca.fixture-primary-21.com', `${'a'.repeat(64)}.fixture-content-21.net`, /canonical DNS/]
  ]) {
    assert.throws(() => initialize(rejected, domain, content, 'must-not-run'), expected)
    assert(!existsSync(rejected))
  }
  const pub = join(dir, 'public')
  const pin = createHash('sha256')
    .update(readFileSync(join(pub, 'config.pub'), 'utf8').trim())
    .digest('hex')
  const app = 'net.example.private'
  const base = compileInstance(pub, pin, app)
  const original = JSON.parse(Buffer.from(base.bundle.payload, 'base64url'))
  const key = readFileSync(join(dir, 'offline/config.key'))
  const compile = (changes) => {
    const bytes = Buffer.from(JSON.stringify({ ...original, ...changes }))
    const envelope = {
      payload: bytes.toString('base64url'),
      signature: sign(null, bytes, key).toString('base64url')
    }
    return compileInstance(pub, pin, app, { envelope })
  }
  assert.equal(base.origins.content, 'https://files.fixture-content-21.net')
  assert.throws(
    () =>
      compile({
        origins: { ...base.origins, content: 'https://files.fixture-primary-21.com:444' }
      }),
    crossSite
  )
  assert.throws(
    () => compile({ origins: { ...base.origins, content: 'https://192.0.2.17' } }),
    /canonical DNS/
  )
  assert.throws(
    () => compile({ alternates: { relay: ['https://alt.fixture-content-21.net'] } }),
    crossSite
  )
  assert.throws(
    () => compile({ projectReports: { reports: 'https://reports.fixture-content-21.net' } }),
    crossSite
  )
  assert.equal(
    compile({ alternates: { relay: ['https://alt.fixture-third-21.org'] } }).issuer,
    base.issuer
  )
  console.log(
    'OK: offline cross-site initialization, pre-write refusals, signed origins, alternates and reports'
  )
}
