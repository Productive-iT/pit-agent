import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LEGACY_APP_NAME } from '../../shared/brand'
import {
  LEGACY_USER_DATA_FOLDER,
  USER_DATA_FOLDER,
  migrateLegacyUserData,
  stableUserDataPath,
  userDataOverride,
} from '../userDataPath'

const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-userdata-'))
  tempRoots.push(root)
  return root
}

describe('userDataOverride', () => {
  it('accepts an equals-form QA path without exposing any settings values', () => {
    const dir = path.join('qa-fixture', 'user-data')
    expect(userDataOverride(['app.exe', `--user-data-dir=${dir}`])).toBe(path.resolve(dir))
  })

  it('accepts the separate argument form and ignores missing values', () => {
    const dir = path.join('qa-fixture', 'separate')
    expect(userDataOverride(['app.exe', '--user-data-dir', dir])).toBe(path.resolve(dir))
    expect(userDataOverride(['app.exe', '--user-data-dir'])).toBeUndefined()
  })
})

describe('stable product data location', () => {
  it('uses the PIT Agent folder while remembering the legacy name', () => {
    expect(USER_DATA_FOLDER).toBe('PIT Agent')
    expect(LEGACY_USER_DATA_FOLDER).toBe(LEGACY_APP_NAME)
    expect(stableUserDataPath(path.join('qa-root', 'AppData', 'Roaming'))).toBe(
      path.join('qa-root', 'AppData', 'Roaming', USER_DATA_FOLDER),
    )
  })
})

describe('migrateLegacyUserData', () => {
  it('copies the legacy folder when only the old userData exists', () => {
    const appData = tempRoot()
    const legacy = path.join(appData, LEGACY_USER_DATA_FOLDER)
    const next = path.join(appData, USER_DATA_FOLDER)
    fs.mkdirSync(path.join(legacy, 'conversations'), { recursive: true })
    fs.writeFileSync(path.join(legacy, 'conversations', 'chat.json'), '{"id":"legacy"}')

    const result = migrateLegacyUserData(appData)
    expect(result).toEqual({ status: 'migrated', from: legacy, to: next })
    expect(fs.readFileSync(path.join(next, 'conversations', 'chat.json'), 'utf8')).toBe('{"id":"legacy"}')
    expect(fs.existsSync(legacy)).toBe(true)
  })

  it('skips when the new userData folder already exists', () => {
    const appData = tempRoot()
    fs.mkdirSync(path.join(appData, LEGACY_USER_DATA_FOLDER), { recursive: true })
    fs.mkdirSync(path.join(appData, USER_DATA_FOLDER), { recursive: true })
    fs.writeFileSync(path.join(appData, USER_DATA_FOLDER, 'settings.json'), '{"kept":true}')

    expect(migrateLegacyUserData(appData)).toEqual({ status: 'skipped', reason: 'new-exists' })
    expect(fs.readFileSync(path.join(appData, USER_DATA_FOLDER, 'settings.json'), 'utf8')).toBe('{"kept":true}')
  })

  it('skips when neither folder exists', () => {
    const appData = tempRoot()
    expect(migrateLegacyUserData(appData)).toEqual({ status: 'skipped', reason: 'legacy-missing' })
    expect(fs.existsSync(path.join(appData, USER_DATA_FOLDER))).toBe(false)
  })
})
