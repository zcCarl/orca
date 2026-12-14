import { readFile, writeFile, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { withFileTransactionLock } from '../filesystem/file-transaction-lock'
import { registerReleaseFloor, advanceReleaseFloor } from '../../shared/private-cloud/releases'

export function persistReleaseFloor(path: string) {
  registerReleaseFloor((next) =>
    withFileTransactionLock(path, async () => {
      const saved = await readFile(path, 'utf8').catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') {
          return null
        }
        throw err
      })
      if (!advanceReleaseFloor(saved, next)) {
        return
      }
      const temp = `${path}.${randomUUID()}.pending`
      try {
        await writeFile(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx', flush: true })
        await rename(temp, path)
      } finally {
        await rm(temp, { force: true })
      }
    })
  )
}
