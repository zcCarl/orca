import { privateInstanceExpired, privateOrigins } from '../../shared/private-cloud/instance'
import { cleanCloudServiceOrigin } from '../../shared/network/cloud-service-url'

// The connector's canonical host. connector.onorca.dev still serves the same service, so released
// desktops that default to it keep working.
export const DEFAULT_CONNECTOR_ORIGIN = privateOrigins?.connector ?? 'https://connector.orca.dev'

export function resolveConnectorOrigin(env: NodeJS.ProcessEnv, packaged: boolean): string {
  if (privateInstanceExpired()) {
    throw new Error('expired_instance_update')
  }
  return (
    privateOrigins?.connector ??
    cleanCloudServiceOrigin(env.ORCA_CONNECTOR_URL, !packaged) ??
    DEFAULT_CONNECTOR_ORIGIN
  )
}
