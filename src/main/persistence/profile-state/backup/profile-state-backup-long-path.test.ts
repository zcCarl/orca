import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  openProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from '../database/profile-state-database'
import {
  importProfileStateJson,
  readProfileStateSnapshot
} from '../documents/profile-state-documents'
import { writeProfileStateBackup } from './profile-state-backup-job'
import {
  createProfileStateDatabaseBackupId,
  profileStateDatabaseBackupPath,
  profileStateDatabaseBackups
} from './profile-state-backup-path'
import { profileStateBackupTemporaryPath } from './profile-state-backup-temporary-files'

it.each(['inline', 'worker'])(
  'publishes a readable %s backup in a deep profile directory',
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-deep-backup-'))
    try {
      const profileId = 'deep-backup'
      const id = createProfileStateDatabaseBackupId()
      const file = 'profile-state.db'
      const width = 232 - profileStateDatabaseBackupPath(join(root, file), id).length - 1
      const dir = join(root, 'p'.repeat(Math.max(1, width)))
      mkdirSync(dir)
      const databasePath = join(dir, file)
      const targetPath = profileStateDatabaseBackupPath(databasePath, id)
      const state = { settings: { theme: 'dark' }, extension: { witness: '保留' } }
      const { db } = openProfileStateDatabase(databasePath, profileId)
      try {
        importProfileStateJson(db, JSON.stringify(state))
      } finally {
        db.close()
      }
      // Opening the WAL source read-only can create its own -wal and -shm files.
      openProfileStateDatabaseReadOnly(databasePath, profileId).db.close()
      const original = readdirSync(dir)
      const job = { databasePath, profileId, targetPath }
      await writeProfileStateBackup(
        mode === 'worker'
          ? { ...job, temporaryPath: profileStateBackupTemporaryPath(targetPath) }
          : job
      )
      expect(profileStateDatabaseBackups(databasePath).map((backup) => backup.id)).toEqual([id])
      for (const path of [databasePath, targetPath]) {
        const snapshot = openProfileStateDatabaseReadOnly(path, profileId)
        try {
          expect(JSON.parse(readProfileStateSnapshot(snapshot.db).json)).toEqual(state)
        } finally {
          snapshot.db.close()
        }
      }
      expect(readdirSync(dir).sort()).toEqual([...original, `${file}.backup.${id}.db`].sort())
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
