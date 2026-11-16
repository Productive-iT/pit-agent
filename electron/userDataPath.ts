import fs from 'node:fs'
import path from 'node:path'
import { APP_NAME, LEGACY_APP_NAME } from '../shared/brand'

/** Current product userData folder under AppData / XDG config. */
export const USER_DATA_FOLDER = APP_NAME

/** The legacy directory used before the PIT Agent userData rename. */
export const LEGACY_USER_DATA_FOLDER = LEGACY_APP_NAME

export type UserDataMigrationResult =
  | { status: 'migrated'; from: string; to: string }
  | { status: 'skipped'; reason: 'new-exists' | 'legacy-missing' | 'same-path' }

type MigrationFs = {
  existsSync: (target: string) => boolean
  cpSync: (source: string, destination: string, options: { recursive: boolean }) => void
}

/** Return the explicit QA user-data directory, if the launcher supplied one. */
export function userDataOverride(argv: string[] = process.argv): string | undefined {
  const index = argv.findIndex((argument) => argument === '--user-data-dir' || argument.startsWith('--user-data-dir='))
  if (index < 0) return undefined
  const raw = argv[index].includes('=') ? argv[index].slice(argv[index].indexOf('=') + 1) : argv[index + 1]
  return raw?.trim() ? path.resolve(raw.trim()) : undefined
}

export function stableUserDataPath(appDataPath: string): string {
  return path.join(appDataPath, USER_DATA_FOLDER)
}

/**
 * One-time copy from the legacy "VD Agent" folder into "PIT Agent".
 * Never deletes the legacy folder. Skips when the new folder already exists.
 */
export function migrateLegacyUserData(appDataPath: string, io: MigrationFs = fs): UserDataMigrationResult {
  const from = path.join(appDataPath, LEGACY_USER_DATA_FOLDER)
  const to = path.join(appDataPath, USER_DATA_FOLDER)
  if (path.resolve(from) === path.resolve(to)) return { status: 'skipped', reason: 'same-path' }
  if (io.existsSync(to)) return { status: 'skipped', reason: 'new-exists' }
  if (!io.existsSync(from)) return { status: 'skipped', reason: 'legacy-missing' }
  io.cpSync(from, to, { recursive: true })
  return { status: 'migrated', from, to }
}
