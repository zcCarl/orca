import deployment from './deployment.json'

// Relocated daemon hosts resolve paths without loading the cloud signature library.
function deploymentFolder(value: { kind: string; namespace?: unknown }): string | null {
  if (value.kind === 'upstream') {
    return null
  }
  if (
    value.kind !== 'selfHosted' ||
    typeof value.namespace !== 'string' ||
    !/^[a-f0-9]{16}$/.test(value.namespace)
  ) {
    throw new Error('invalid_private_deployment')
  }
  return `orca-private-${value.namespace}`
}

export const privateFolder = deploymentFolder(deployment)
