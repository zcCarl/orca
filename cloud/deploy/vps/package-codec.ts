import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readBotPackageArchive } from '../../../src/main/bots/sharing/bot-package-archive'
import { extractSkillPackageArchive } from '../../../src/main/skills/package-archive/skill-package-extraction'
import { extractSkillBundleArchive } from '../../../src/main/skills/bundle-archive/skill-bundle-extraction'
import {
  openSkillTarGzip,
  parseSkillTarHeader
} from '../../../src/main/skills/package-archive/skill-package-tar'
import { marked } from 'marked'

export function markdown(raw: string) {
  return marked.parse(raw, { async: false })
}
export async function inspectPackage(archivePath: string, expectedArchiveSha256: string) {
  const archive = await openSkillTarGzip(archivePath)
  let first
  try {
    first = parseSkillTarHeader(await archive.reader.readExact(512))?.path
  } finally {
    archive.abort(Error('type_detected'))
    await archive.archiveIdentity.catch(() => undefined)
  }
  const dir = await mkdtemp(join(tmpdir(), 'private-inspect-'))
  try {
    const args = { archivePath, destinationDirectory: join(dir, 'staging'), expectedArchiveSha256 }
    if (first === 'manifest.json') {
      const { manifest } = await extractSkillPackageArchive(args)
      return { kind: 'skill', name: manifest.name, packageDigest: manifest.packageDigest, manifest }
    }
    if (first === 'plugin.json') {
      const { manifest } = await extractSkillBundleArchive(args)
      return {
        kind: 'skill',
        name: manifest.bundleName,
        packageDigest: manifest.bundleDigest,
        manifest
      }
    }
    if (first === 'dev.orca.bot-sharing/manifest.json') {
      const { transport: manifest } = await readBotPackageArchive({
        ...args,
        expected: { archiveSha256: expectedArchiveSha256 }
      })
      return { kind: 'bot', name: manifest.name, packageDigest: manifest.botDigest, manifest }
    }
    throw new Error('unknown_package')
  } finally {
    if (dir.startsWith(join(tmpdir(), 'private-inspect-')))
      await rm(dir, { recursive: true, force: true })
  }
}
