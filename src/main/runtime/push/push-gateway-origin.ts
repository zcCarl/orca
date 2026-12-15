import { privateInstanceExpired, privateOrigins } from '../../../shared/private-cloud/instance'
import { cleanCloudServiceOrigin } from '../../../shared/network/cloud-service-url'

export function resolvePushGatewayOrigin(env: NodeJS.ProcessEnv, packaged: boolean): string {
  if (privateInstanceExpired()) {
    throw new Error('expired_instance_update')
  }
  return (
    privateOrigins?.push ??
    cleanCloudServiceOrigin(env.ORCA_PUSH_GATEWAY_URL, !packaged) ??
    'https://push.onorca.dev'
  )
}
