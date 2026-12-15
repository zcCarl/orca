import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openInMemoryCloudDatabase } from '@orca-cloud/cloud-database'
import { expect, it } from 'vitest'
import { distributionSchema, loadDistribution } from './distribution.js'

it('accepts a signed release index again only if its revision still identifies the same bytes', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const key = publicKey.export({ format: 'pem', type: 'spki' }).toString()
  const directory = await mkdtemp(join(tmpdir(), 'orca-release-'))
  const db = await openInMemoryCloudDatabase([
    ...distributionSchema,
    'CREATE TABLE audit (actor TEXT, action TEXT, subject TEXT, at_ms BIGINT)'
  ])
  const origin = 'https://updates.example.test'
  const service = { db, instance: 'test', origins: { distribution: origin } }
  async function load(revision: number, tag: string) {
    const bytes = Buffer.from(
      JSON.stringify({
        schema: 1,
        instanceId: 'test',
        mobileId: 'test.example.orca',
        revision,
        expiresAt: 4102444800000,
        origin,
        releases: [{ tag, version: tag, channel: 'stable', publishedAt: 1, files: [] }]
      })
    )
    await writeFile(
      join(directory, 'active.json'),
      JSON.stringify({
        payload: bytes.toString('base64url'),
        signature: sign(null, bytes, privateKey).toString('base64url')
      })
    )
    return loadDistribution(service, directory, key)
  }
  try {
    await mkdir(join(directory, 'objects'))
    await expect(load(2, '2.0.0')).resolves.toMatchObject({ document: { revision: 2 } })
    await expect(load(2, '2.0.0')).resolves.toMatchObject({ document: { revision: 2 } })
    await expect(load(2, '3.0.0')).rejects.toThrow('release_rollback')
    await expect(load(1, '1.0.0')).rejects.toThrow('release_rollback')
    await expect(load(3, '3.0.0')).resolves.toMatchObject({ document: { revision: 3 } })
    expect(await db.query('SELECT subject FROM audit ORDER BY subject')).toEqual([
      { subject: '2' },
      { subject: '3' }
    ])
  } finally {
    await db.close()
    await rm(directory, { recursive: true, force: true })
  }
})
