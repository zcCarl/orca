import { privateFolder } from './instance-folder'

export const managedHostDataPath = privateFolder ? `.orca/${privateFolder}` : '.orca'
export const managedHostInstallName = privateFolder ? `.${privateFolder}-remote` : '.orca-remote'
