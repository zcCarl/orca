import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { privateFolder } from '../../src/shared/private-cloud/instance-folder'

export function createInstanceFolderPlugin(): Plugin {
  const path = resolve('src/shared/private-cloud/instance-folder.ts')
  return {
    name: 'orca-worker-instance-folder',
    enforce: 'pre',
    load(id) {
      // Keep variable-size signed manifests out of every lightweight worker.
      return resolve(id) === path
        ? `export const privateFolder = ${JSON.stringify(privateFolder)}`
        : null
    }
  }
}
