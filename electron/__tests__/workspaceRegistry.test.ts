// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { WorkspaceRegistry, normalizeWorkspaceRoot } from '../lib/workspaceRegistry'

describe('workspaceRegistry', () => {
  const cleanups: string[] = []
  afterEach(() => {
    for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('trusts roots remembered from openDirectory and recent file entries', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-reg-'))
    cleanups.push(dir)
    const file = path.join(dir, 'recent-workspaces.json')
    const registry = new WorkspaceRegistry(file)
    expect(registry.isTrusted(path.join(dir, 'work'))).toBe(false)
    await registry.remember(path.join(dir, 'work'))
    expect(registry.isTrusted(path.join(dir, 'work'))).toBe(true)
    expect(registry.isTrusted(path.join(dir, 'other'))).toBe(false)

    const reloaded = new WorkspaceRegistry(file)
    await reloaded.load()
    expect(reloaded.isTrusted(path.join(dir, 'work'))).toBe(true)
  })

  it('normalizes case and trailing separators on win32-style paths', () => {
    if (process.platform !== 'win32') return
    const a = normalizeWorkspaceRoot('C:\\Work\\Project\\')
    const b = normalizeWorkspaceRoot('c:/work/project')
    expect(a).toBe(b)
  })
})
