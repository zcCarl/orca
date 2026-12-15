import { shareClients } from './verify-share-clients.mts'
import { withSharingBrowser } from './verify-sharing-edge.mjs'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { id } from '../../apps/private-api/dist/core.js'
import { createSkillPackageArchive } from '../../../src/main/skills/package-archive/skill-package-creation.ts'
import { createSkillBundleArchive } from '../../../src/main/skills/bundle-archive/skill-bundle-creation.ts'
import { writeBotPackageArchive } from '../../../src/main/bots/sharing/bot-package-archive.ts'
import { uploadSkillPackageToSignedPolicy } from '../../../src/main/skills/cloud/skill-cloud-direct-upload.ts'
import { downloadSkillPackageGrant } from '../../../src/main/skills/package-download/skill-package-download.ts'

export async function verifySharing(options) {
  return withSharingBrowser(options.service, (browser) => exerciseSharing(options, browser))
}

async function exerciseSharing(
  { api, root, service, base, token, other, peer, orgId, otherOrg },
  browser
) {
  async function call(path, method = 'GET', body, auth = token, headers = {}, expected = 200) {
    const r = await fetch(base + path, {
      method,
      headers: {
        ...headers,
        ...(auth ? { authorization: 'Bearer ' + auth } : {}),
        'content-type': 'application/json'
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual'
    })
    const data = await r.json().catch(() => ({}))
    if (r.status !== expected)
      throw new Error(
        `${method} ${path.split('/').slice(0, 3).join('/')} ${r.status} ${data.error} expected ${expected}`
      )
    return data
  }
  const artifacts = '/v1/artifacts',
    header = { 'idempotency-key': id() }
  const body = {
    title: 'Test',
    fileName: 'sample.md',
    contentType: 'text/markdown',
    content: '# Example'
  }
  const create = () => call(artifacts, 'POST', body, token, header, 201)
  const first = await create(),
    again = await create()
  assert.equal(first.editToken, again.editToken)
  assert.equal((await call(artifacts)).artifacts.length, 1)
  assert.equal((await call(artifacts, 'GET', undefined, other)).artifacts.length, 0)
  const edit = { 'x-orca-edit-token': first.editToken },
    target = artifacts + '/' + first.artifact.slug
  await call(target, 'PUT', body, token, {}, 403)
  const content = '/content/' + first.artifact.slug
  const markdown = await fetch(base + content)
  assert((await markdown.text()).includes('<h1>Example</h1>'))
  await call(
    target,
    'PUT',
    { ...body, contentType: 'text/html', content: '<p>changed</p>' },
    token,
    edit
  )
  const html = await fetch(base + content)
  assert(html.headers.get('content-security-policy').includes('sandbox allow-scripts;'))
  assert.equal(await html.text(), '<p>changed</p>')
  await browser?.artifact(first.shareUrl, content)
  await call(target, 'DELETE', undefined, token, edit, 204)
  await browser?.revoked(first.shareUrl)
  await browser?.revoked(service.origins.content + content)
  await call(content, 'GET', undefined, null, {}, 404)
  console.log(
    'OK: Artifact idempotency / profile isolation / edit approval / Markdown and sandboxed HTML / revocation'
  )
  const preview = await shareClients(root, base)
  const sourceDirectory = join(root, 'skill-sample'),
    companionDirectory = join(root, 'companion-sample'),
    contentDirectory = join(root, 'bot-sample')
  await mkdir(sourceDirectory)
  await mkdir(companionDirectory)
  await mkdir(join(contentDirectory, 'dev.orca.bot-sharing'), { recursive: true })
  const bot = {
    schemaVersion: 1,
    name: 'Test',
    purpose: 'Sample',
    agentHint: 'claude',
    skills: [],
    tools: [
      {
        id: 'docs',
        name: 'docs',
        url: 'https://docs.example.test/mcp',
        headerNames: ['Authorization']
      },
      { id: 'extra', name: 'extra', url: 'https://extra.example.test/mcp', headerNames: [] }
    ],
    connectors: [{ kind: 'slack' }],
    schedules: [
      {
        id: 'daily',
        name: 'Daily summary',
        prompt: 'Summarize the example',
        rrule: '0 9 * * *',
        timezone: 'UTC',
        results: 'slack-channel'
      }
    ],
    eventSuggestions: [],
    memory: []
  }
  await writeFile(join(contentDirectory, 'dev.orca.bot-sharing', 'bot.json'), JSON.stringify(bot))
  for (const format of ['single', 'bundle', 'bot']) {
    const kind = format === 'bot' ? 'bot' : 'skill'
    const args = {
      packageId: id(),
      versionId: '1.0.0'.replaceAll('.', '-'),
      archivePath: join(root, format + '.tgz')
    }
    async function publish(args) {
      const text =
        format === 'bot'
          ? `Sample ${args.versionId}`
          : `---\nname: example\ndescription: Synthetic\n---\nHello ${format} ${args.versionId}\n`
      await writeFile(
        format === 'bot' ? join(contentDirectory, 'SOUL.md') : join(sourceDirectory, 'SKILL.md'),
        text
      )
      const companion = `---\nname: companion\ndescription: Synthetic companion\n---\nSecond item ${args.versionId}\n`
      if (format === 'bundle') await writeFile(join(companionDirectory, 'SKILL.md'), companion)
      const archive =
        format === 'bot'
          ? await writeBotPackageArchive({
              ...args,
              contentDirectory,
              name: 'bot-example',
              displayName: 'Test',
              description: 'Sample'
            })
          : format === 'bundle'
            ? await createSkillBundleArchive({
                ...args,
                sources: [{ sourceDirectory }, { sourceDirectory: companionDirectory }],
                bundleName: 'test-bundle'
              })
            : await createSkillPackageArchive({ ...args, sourceDirectory })
      const { archiveSha256, compressedBytes } = archive,
        uploads = '/v1/skill-packages/uploads'
      const { upload } = await call(
        uploads,
        'POST',
        { expectedArchiveSha256: archiveSha256, expectedCompressedBytes: compressedBytes },
        token,
        { 'idempotency-key': id() },
        201
      )
      await uploadSkillPackageToSignedPolicy({
        policy: upload.policy,
        archivePath: args.archivePath,
        expectedBytes: compressedBytes,
        fetcher: (url, init) => {
          assert.equal(new URL(url).origin, service.origins.share)
          return fetch(base + new URL(url).pathname, init)
        }
      })
      const finalize = () => call(`${uploads}/${upload.id}/finalize`, 'POST', {})
      const { version } = await finalize()
      assert.equal(version.archiveSha256, archiveSha256)
      assert.equal((await finalize()).version.packageId, args.packageId)
      return { version, archiveSha256, compressedBytes, text, companion }
    }
    const initialPackage = await publish(args)
    const { version, archiveSha256, compressedBytes } = initialPackage
    const pkgs = `/v1/${kind}-packages`,
      shares = `/v1/${kind}-shares`
    assert.equal((await call(pkgs + '/by-name/' + version.name)).package.id, args.packageId)
    const { share } = await call(
      `${pkgs}/${args.packageId}/shares`,
      'POST',
      kind === 'bot' ? { mode: 'canonical', pinnedVersionId: args.versionId } : {},
      token,
      { 'idempotency-key': id() }
    )
    const url = shares + '/' + share.id
    assert.equal(share.audience, 'private')
    await call(url, 'GET', undefined, null, {}, 401)
    await call(url, 'GET', undefined, peer, {}, 403)
    await preview(kind, share.id, args.versionId, token, true)
    const manager = '/v1/web/sharing'
    const snapshot = async () =>
      (await api(manager)).packages.find((p) => p.packageId === args.packageId)
    const initial = (await snapshot()).links[0]
    const change = {
      action: 'change',
      link: share.id,
      expected: initial.updated,
      pin: args.versionId,
      days: 7,
      audience: 'team'
    }
    await api(manager, change)
    await api(manager, change, null, 409)
    const install = (pkg, status, restricted = false) =>
      preview(kind, share.id, pkg.version.versionId, peer, restricted, { format, pkg, status })
    await install(initialPackage, 'installed', true)
    const previous = await call(
      url + '/download-grants',
      'POST',
      { versionId: args.versionId },
      peer
    )
    await api(manager, {
      ...change,
      expected: (await snapshot()).links[0].updated,
      audience: 'public'
    })
    await call(new URL(previous.grant.url).pathname, 'GET', undefined, null, {}, 404)
    await preview(kind, share.id, args.versionId, peer, false)
    const independent = {
      action: 'create',
      request: id(),
      packageId: args.packageId,
      days: 2,
      audience: 'private',
      pin: args.versionId
    }
    await api(manager, independent)
    await api(manager, independent)
    const copies = (await snapshot()).links
    assert.equal(copies.length, 2)
    const extra = copies.find((l) => l.link !== share.id)
    await api(manager, { action: 'revoke', link: extra.link, expected: extra.updated })
    await call(shares + '/' + extra.link, 'GET', undefined, token, {}, 404)
    const resolved = await call(url, 'GET', undefined, null)
    assert.equal(resolved.share.version.archiveSha256, archiveSha256)
    const { grant } = await call(
      url + '/download-grants',
      'POST',
      { versionId: args.versionId },
      null
    )
    const downloaded = await downloadSkillPackageGrant({
      ...grant,
      expectedArchiveSha256: archiveSha256,
      expectedCompressedBytes: compressedBytes,
      temporaryRoot: root,
      allowedOrigins: [service.origins.content],
      requireHttps: true,
      fetcher: (url, init) => fetch(base + new URL(url).pathname, init)
    })
    assert((await readFile(downloaded.archivePath)).equals(await readFile(args.archivePath)))
    await downloaded.cleanup()
    await browser?.download(grant.url, args.archivePath)
    const second = { ...args, versionId: '2-0-0', archivePath: join(root, format + '-2.tgz') }
    const next = await publish(second)
    assert.notEqual(next.archiveSha256, archiveSha256)
    assert.notEqual(next.version.packageDigest, version.packageDigest)
    assert.equal((await snapshot()).current, second.versionId)
    assert.equal((await snapshot()).versions.length, 2)
    const resolveVersion = async () =>
      (await call(url, 'GET', undefined, null)).share.version.versionId
    assert.equal(await resolveVersion(), args.versionId)
    async function repin(pin) {
      const entry = (await snapshot()).links.find((l) => l.link === share.id)
      await api(manager, { ...change, expected: entry.updated, audience: 'public', pin })
    }
    await repin(kind === 'bot' ? second.versionId : null)
    await browser?.revoked(grant.url)
    assert.equal(await resolveVersion(), second.versionId)
    await call(new URL(grant.url).pathname, 'GET', undefined, null, {}, 404)
    await call(url + '/download-grants', 'POST', { versionId: args.versionId }, null, {}, 409)
    await install(next, 'updated')
    await repin(args.versionId)
    assert.equal(await resolveVersion(), args.versionId)
    await install(initialPackage, 'updated')
    if (kind === 'skill') {
      await repin(second.versionId)
      await install(next, 'conflict')
    }
    const pending = await call(url + '/download-grants', 'POST', {}, null)
    await call(url, 'DELETE', undefined, token, {}, 204)
    await browser?.revoked(pending.grant.url)
    await call(new URL(pending.grant.url).pathname, 'GET', undefined, null, {}, 404)
    await api(manager, { ...independent, request: id(), pin: second.versionId, audience: 'public' })
    const expiring = (await snapshot()).links[0]
    const expiringPath = shares + '/' + expiring.link
    const active = await call(expiringPath + '/download-grants', 'POST', {}, null)
    await service.db.query('UPDATE shares SET expires=? WHERE link=?', [
      Date.now() - 1000,
      expiring.link
    ])
    await call(expiringPath, 'GET', undefined, null, {}, 404)
    await call(new URL(active.grant.url).pathname, 'GET', undefined, null, {}, 404)
    assert.equal((await snapshot()).links.length, 0)
    if (format === 'single') {
      const restricted = await call(
        `${pkgs}/${args.packageId}/shares`,
        'POST',
        { audience: 'team' },
        token,
        { 'idempotency-key': id() }
      )
      const path = shares + '/' + restricted.share.id
      await call(path, 'GET', undefined, null, {}, 401)
      const { grant: memberGrant } = await call(path + '/download-grants', 'POST', {}, peer)
      await call('/v1/desktop/auth/org', 'POST', { orgId: otherOrg }, peer)
      await call(path, 'GET', undefined, peer, {}, 403)
      await call(new URL(memberGrant.url).pathname, 'GET', undefined, null, {}, 403)
      await call('/v1/desktop/auth/org', 'POST', { orgId }, peer)
      await call(path, 'DELETE', undefined, token, {}, 204)
    }
    console.log(
      `OK: ${format} desktop archive / multipart / validate / finalize / restricted preview and grant / console audience / anonymous download / two versions / repin / expiry and revoked grants`
    )
  }
}
