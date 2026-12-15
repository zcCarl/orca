import { randomUUID } from 'node:crypto'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { privateCloud, privateInstanceExpired } from '../../../../../shared/private-cloud/instance'
import type {
  PhoneSkillReviewRequest,
  PhoneSkillInstallRequest
} from '../../../../../shared/rpc-contract/skills/skills-share-params'
import {
  PhoneSkillReviewResult,
  PhoneSkillInstallResult,
  type PhoneSkillOutcome,
  type PhoneSkillReview
} from '../../../../../shared/skills/sharing/phone-skill-share'
import { ensureActiveOrcaProfile } from '../../../../orca-profiles/profile-index-store'
import { SkillCloudService } from '../../../../skills/cloud/skill-cloud-package-service'
import { SkillCloudRequestError } from '../../../../skills/cloud/skill-cloud-request-error'
import type { RpcContext } from '../../core'
import { inspectTarget, reviewedVersion } from './phone-skill-preview'

type Review = {
  owner: string
  expires: number
  request: PhoneSkillReviewRequest
  fingerprint: string
  target: string
  ids: string[]
}
type Issue = Exclude<PhoneSkillOutcome, { status: 'result' }>
const reviews = new WeakMap<RpcContext['runtime'], Map<string, Review>>()

function owner(context: RpcContext, namespace: string, userData: string) {
  const { caller, callerScope, pairedDeviceId, pairedDeviceParentId, clientKind, signal } = context
  if (
    !privateCloud ||
    privateInstanceExpired() ||
    privateCloud.namespace !== namespace ||
    signal?.aborted ||
    callerScope?.kind !== 'mobile' ||
    clientKind !== 'mobile' ||
    !pairedDeviceId ||
    caller?.kind !== 'paired-device' ||
    caller.agent ||
    caller.deviceId !== pairedDeviceId
  ) {
    return null
  }
  const { profile } = ensureActiveOrcaProfile(userData)
  const cloud = profile.cloud
  return JSON.stringify([
    privateCloud.instanceId,
    privateCloud.revision,
    userData,
    pairedDeviceId,
    pairedDeviceParentId,
    profile.id,
    cloud?.userId,
    cloud?.cloudProfileId,
    cloud?.activeOrgId
  ])
}

function issue(error: unknown): Issue {
  if (error instanceof SkillCloudRequestError) {
    switch (error.statusCode) {
      case 401:
        return { status: 'sign-in' }
      case 403:
        return { status: 'denied' }
      case 404:
      case 410:
        return { status: 'stopped' }
      case 409:
        return { status: 'changed' }
    }
  }
  return { status: 'failed' }
}

export async function reviewPhoneSkill(
  request: PhoneSkillReviewRequest,
  context: RpcContext
): Promise<PhoneSkillReview | Issue> {
  try {
    const userData = getAppEnvironment().getPath('userData')
    const stamp = owner(context, request.namespace, userData)
    if (!stamp) {
      return { status: 'unavailable' }
    }
    const share = await new SkillCloudService(userData).resolveShare(request.shareId, {})
    if (share.status !== 'ok') {
      return { status: 'sign-in' }
    }
    if (
      share.value.id !== request.shareId ||
      owner(context, request.namespace, userData) !== stamp
    ) {
      return { status: 'changed' }
    }
    const version = reviewedVersion(share.value.version)
    const { skills, target } = await inspectTarget(context.runtime, version, request.destination)
    if (owner(context, request.namespace, userData) !== stamp) {
      return { status: 'changed' }
    }
    const reviewId = randomUUID()
    const { versionId, archiveSha256, compressedBytes } = version.pkg
    const result = PhoneSkillReviewResult.parse({
      status: 'ready',
      reviewId,
      versionId,
      name: version.name,
      description: version.description,
      compressedBytes,
      archiveSha256,
      skills
    })
    const pending = reviews.get(context.runtime) ?? new Map<string, Review>()
    for (const [key, entry] of pending) {
      if (entry.expires <= Date.now()) {
        pending.delete(key)
      }
    }
    if (pending.size >= 64) {
      pending.delete(pending.keys().next().value!)
    }
    pending.set(reviewId, {
      owner: stamp,
      request: structuredClone(request),
      expires: Date.now() + 300_000,
      fingerprint: version.fingerprint,
      target,
      ids: skills.map((s) => s.id)
    })
    reviews.set(context.runtime, pending)
    return result
  } catch (error) {
    return issue(error)
  }
}

export async function installPhoneSkill(
  { reviewId, selectedSkillIds }: PhoneSkillInstallRequest,
  context: RpcContext
): Promise<PhoneSkillOutcome> {
  try {
    const pending = reviews.get(context.runtime)
    const entry = pending?.get(reviewId)
    if (!entry || entry.expires <= Date.now()) {
      return { status: 'expired' }
    }
    const { namespace, shareId, destination } = entry.request
    const userData = getAppEnvironment().getPath('userData')
    const current = () =>
      owner(context, namespace, userData) === entry.owner && entry.expires > Date.now()
    if (!current() || !selectedSkillIds.every((id) => entry.ids.includes(id))) {
      return { status: 'denied' }
    }
    // Consume before any await, even if an install reply is lost.
    pending?.delete(reviewId)
    const service = new SkillCloudService(userData)
    const share = await service.resolveShare(shareId, {})
    if (share.status !== 'ok') {
      return { status: 'sign-in' }
    }
    const version = reviewedVersion(share.value.version)
    if (share.value.id !== shareId || version.fingerprint !== entry.fingerprint || !current()) {
      return { status: 'changed' }
    }
    const preview = await inspectTarget(context.runtime, version, destination)
    if (preview.target !== entry.target || !current()) {
      return { status: 'changed' }
    }
    const download = await service.createDownloadGrant(shareId, {
      versionId: version.pkg.versionId,
      installTarget: 'local'
    })
    if (download.status !== 'ok') {
      return { status: 'sign-in' }
    }
    const { grant } = download.value
    const url = new URL(grant.url)
    if (
      reviewedVersion(download.value.version).fingerprint !== entry.fingerprint ||
      !current() ||
      url.origin !== privateCloud?.origins.content ||
      !/^\/content\/download\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname) ||
      url.href !== `${url.origin}${url.pathname}` ||
      !(Date.parse(grant.expiresAt) > Date.now())
    ) {
      return { status: 'changed' }
    }
    const request = {
      operationId: randomUUID(),
      destination,
      ingress: { kind: 'download-grant' as const, url: grant.url, expiresAt: grant.expiresAt }
    }
    if (version.bundle) {
      const outcome = await context.runtime.installSharedSkillBundleRequest(
        {
          ...request,
          package: version.pkg,
          selectedSkillIds,
          conflictDecisions: selectedSkillIds.map((skillId) => ({
            skillId,
            resolution: 'replace-unmodified'
          }))
        },
        context.signal
      )
      return PhoneSkillInstallResult.parse({
        status: 'result',
        skills: outcome.skills.map(({ name, status }) => ({ name, status }))
      })
    }
    const outcome = await context.runtime.installSharedSkillRequest(
      { ...request, package: version.pkg, conflictResolution: 'replace-unmodified' },
      context.signal
    )
    return PhoneSkillInstallResult.parse({
      status: 'result',
      skills: [{ name: version.name, status: outcome.status }]
    })
  } catch (error) {
    return issue(error)
  }
}
