import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { durableWriteTempPath } from '../../../filesystem/durable-file-write'

// SQLite appends journal suffixes; keep the staging file short and on the same Windows volume.
export function profileStateStagingPath(
  databaseFile: string,
  kind: 'empty' | 'migration' | 'backup'
): string {
  if (process.platform === 'win32') {
    return join(dirname(databaseFile), `${randomUUID()}.tmp`)
  }
  return kind === 'backup'
    ? durableWriteTempPath(databaseFile)
    : `${databaseFile}.${kind}.${process.pid}.${randomUUID()}.tmp`
}
