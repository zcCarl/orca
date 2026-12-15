import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { bootstrapProfileStateAuthority } from './profile-state-authority-bootstrap'
import { migrateProfileStateToSqlite } from './profile-state-migration'

it.each(['empty', 'legacy'])(
  'publishes and reopens a deep %s profile with room for SQLite sidecars',
  (source) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-deep-'))
    try {
      const dir = join(root, 'profiles', 'local-'.padEnd(Math.max(6, 181 - root.length), 'x'))
      mkdirSync(dir, { recursive: true })
      const databaseFile = join(dir, 'profile-state.db')
      const dataFile = join(dir, 'orca-data.json')
      const options = { databaseFile, dataFile, profileId: 'deep-profile' }
      const json = '{"witness":"保留"}'
      if (source === 'legacy') {
        writeFileSync(dataFile, json)
        migrateProfileStateToSqlite({
          ...options,
          expectedLegacyJson: json,
          serializedState: json
        }).authority.close()
        expect(readFileSync(dataFile, 'utf8')).toBe(json)
      } else {
        bootstrapProfileStateAuthority({
          ...options,
          allowEmptyProfileState: true
        }).authority?.close()
      }
      const reopened = bootstrapProfileStateAuthority(options)
      try {
        expect(reopened.classification).toBe(source === 'legacy' ? 'both' : 'sqlite-only')
        expect(reopened.authority).toBeDefined()
        expect(reopened.authority?.readSerializedState()).toBe(
          source === 'legacy' ? json : undefined
        )
      } finally {
        reopened.authority?.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
