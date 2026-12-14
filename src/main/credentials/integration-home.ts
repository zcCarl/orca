import { homedir } from 'node:os'
import { join } from 'node:path'
import { privateFolder } from '../../shared/private-cloud/instance-folder'

// The host key and integration files must outlive disposable profiles but never cross instances.
export function integrationHome(): string {
  return join(homedir(), privateFolder ? `.${privateFolder}` : '.orca')
}
