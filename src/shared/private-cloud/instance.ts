import { expired, signedRevision, verifyInstance, type InstanceBundle } from './signed-manifest'
import deployment from './deployment.json'

export type PrivateOrigin =
  | 'auth'
  | 'console'
  | 'relay'
  | 'push'
  | 'connector'
  | 'share'
  | 'content'
  | 'distribution'
  | 'support'
  | 'projectOidc'
export type PrivateDeployment = {
  kind: 'selfHosted'
  instanceId: string
  namespace: string
  revision: number
  expiresAt?: number | undefined
  issuer: string
  origins: Record<PrivateOrigin, string>
  configKey: string
  releaseKey: string
  mobileId: string
  bundle: InstanceBundle
  projectReports?: Readonly<Record<string, string>>
  alternates?: Partial<Record<PrivateOrigin, string[]>>
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function deploymentShape(value: Record<string, unknown>): value is PrivateDeployment {
  return (
    value.kind === 'selfHosted' &&
    typeof value.namespace === 'string' &&
    typeof value.instanceId === 'string' &&
    typeof value.mobileId === 'string' &&
    typeof value.configKey === 'string' &&
    typeof value.releaseKey === 'string' &&
    typeof value.issuer === 'string' &&
    typeof value.revision === 'number' &&
    Number.isSafeInteger(value.revision) &&
    value.revision > 0 &&
    record(value.origins) &&
    record(value.bundle) &&
    typeof value.bundle.payload === 'string' &&
    typeof value.bundle.signature === 'string' &&
    (value.alternates === undefined ||
      (record(value.alternates) &&
        Object.values(value.alternates).every(
          (urls) => Array.isArray(urls) && urls.every((url) => typeof url === 'string')
        )))
  )
}
// A signed manifest is verified and pinned by the builder, never supplied by a paired host or a repository.
function bundledInstance(item: unknown): Readonly<PrivateDeployment> | null {
  if (!record(item)) {
    throw new Error('invalid_private_deployment')
  }
  if (item.kind === 'upstream') {
    return null
  }
  if (
    !deploymentShape(item) ||
    !/^[a-f0-9]{16}$/.test(item.namespace) ||
    !item.instanceId ||
    !item.configKey ||
    !item.releaseKey ||
    item.issuer !== item.origins.auth
  ) {
    throw new Error('invalid_private_deployment')
  }
  Object.freeze(item.origins)
  return signedRevision(item.bundle, item, item)
}

export const pinnedInstance = bundledInstance(deployment)
export let privateCloud = pinnedInstance
export let privateOrigins = privateCloud?.origins
export function privateInstanceExpired() {
  return !!privateCloud && expired(privateCloud)
}
// Keep the signed high-water mark even when offline past expiry. Never reactivate a superseded service.
export function restoreInstance(bundle: InstanceBundle) {
  if (!pinnedInstance || !privateCloud) {
    throw new Error('not_a_private_build')
  }
  privateCloud = signedRevision(bundle, pinnedInstance, privateCloud)
  privateOrigins = privateCloud.origins
  if (privateInstanceExpired()) {
    console.warn(
      '[private-cloud] configuration expired; cloud access requires a signed update and restart'
    )
  }
}
export function activateInstance(bundle: InstanceBundle) {
  if (!pinnedInstance || !privateCloud) {
    throw new Error('not_a_private_build')
  }
  privateCloud = verifyInstance(bundle, pinnedInstance, privateCloud)
  privateOrigins = privateCloud.origins
}
export const applicationScheme = privateCloud ? `orca-${privateCloud.namespace}` : 'orca'
export { privateFolder } from './instance-folder'
export const privateProductName = 'Orca Private'
export const expiredInstanceCode = 'expired_instance_update'
export function privateShareExample(kind: 'bots' | 'skills') {
  return privateOrigins ? `${privateOrigins.share}/${kind}/share/…` : undefined
}

export function trustedRelayOrigin(origin: string): boolean {
  return !privateOrigins || (!privateInstanceExpired() && origin === privateOrigins.relay)
}
export function checkRelayOrigin(origin: string): void {
  if (!trustedRelayOrigin(origin)) {
    throw new Error('relay_instance_mismatch')
  }
}
