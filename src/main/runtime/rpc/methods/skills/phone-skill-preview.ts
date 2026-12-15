import { createHash } from 'node:crypto'
import { parseSkillBundleManifest } from '../../../../../shared/skills/packages/skill-bundle-manifest'
import { parseSkillPackageManifest } from '../../../../../shared/skills/packages/skill-package-manifest'
import {
  SkillPackageIdentitySchema,
  type SkillInstallDestination
} from '../../../../../shared/skills/installation/skill-install-contract'
import type { SkillCloudVersion } from '../../../../../shared/skills/sharing/skill-cloud-contract'
import type { RpcContext } from '../../core'

export function reviewedVersion(version: SkillCloudVersion) {
  const { packageId, versionId, archiveSha256, compressedBytes, packageDigest } = version
  const identity = { packageId, versionId, archiveSha256, compressedBytes }
  const single = SkillPackageIdentitySchema.parse({ ...identity, packageDigest })
  const manifest =
    'skills' in version.manifest
      ? parseSkillBundleManifest(version.manifest)
      : parseSkillPackageManifest(version.manifest)
  const digest = 'skills' in manifest ? manifest.bundleDigest : manifest.packageDigest
  if (
    digest !== packageDigest ||
    manifest.packageId !== packageId ||
    manifest.versionId !== versionId
  ) {
    throw new Error('skill-share-manifest-mismatch')
  }
  // publishedAt also changes when a share is pinned back to a previously served version.
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([single, manifest, 'publishedAt' in version ? version.publishedAt : null])
    )
    .digest('hex')
  if ('skills' in manifest) {
    return {
      fingerprint,
      name: manifest.bundleName,
      description: manifest.description,
      entries: manifest.skills,
      bundle: true as const,
      pkg: { ...identity, bundleDigest: digest }
    }
  }
  const { name, description, files } = manifest
  return {
    fingerprint,
    name,
    description,
    entries: [{ id: packageId, name, description, digest, files }],
    bundle: false as const,
    pkg: single
  }
}

export type ReviewedVersion = ReturnType<typeof reviewedVersion>

export async function inspectTarget(
  runtime: RpcContext['runtime'],
  version: ReviewedVersion,
  destination: SkillInstallDestination
) {
  const { entries } = version
  const preview = version.bundle
    ? await runtime.previewSharedSkillBundleInstallRequest({
        package: version.pkg,
        destination,
        selectedSkills: entries.map(({ id, name, digest }) => ({ id, name, digest }))
      })
    : await runtime.previewSharedSkillInstallRequest({
        package: version.pkg,
        name: version.name,
        destination
      })
  const states = 'skills' in preview ? preview.skills : [preview]
  const skills = entries.map(({ id, name, description, files }, i) => ({
    id,
    name,
    description,
    currentState: states[i].currentState,
    files: files.map(({ path, size, executable, classification }) => ({
      path,
      size,
      executable,
      classification
    }))
  }))
  return { skills, target: createHash('sha256').update(JSON.stringify(preview)).digest('hex') }
}
