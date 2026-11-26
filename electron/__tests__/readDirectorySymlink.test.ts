// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<any>>(),
}))

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => Promise<any>) => mocks.handlers.set(channel, handler) },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: class {},
}))

import { registerFsHandlers } from '../handlers/fs'

function tryCreateDirSymlink(target: string, link: string): boolean {
  try {
    fs.symlinkSync(target, link, 'dir')
    return true
  } catch {
    return false
  }
}

describe('fs:readDirectory isSymlink', () => {
  let root = ''

  beforeEach(() => {
    mocks.handlers.clear()
    registerFsHandlers(() => null, () => root)
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-readdir-'))
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('marks symbolic links with isSymlink and keeps sort/filters', async (ctx) => {
    fs.mkdirSync(path.join(root, 'real-dir'))
    fs.writeFileSync(path.join(root, 'a.txt'), 'x')
    fs.writeFileSync(path.join(root, '.hidden'), 'x')
    fs.mkdirSync(path.join(root, 'node_modules'))
    const target = path.join(root, 'real-dir')
    const link = path.join(root, 'linked-dir')
    if (!tryCreateDirSymlink(target, link)) {
      // Symlinks may require elevation on some Windows images.
      ctx.skip()
    }
    const read = mocks.handlers.get('fs:readDirectory')!
    const entries = await read(null, root)
    expect(Array.isArray(entries)).toBe(true)
    const names = (entries as any[]).map((entry) => entry.name)
    expect(names).not.toContain('.hidden')
    expect(names).not.toContain('node_modules')
    const linked = (entries as any[]).find((entry) => entry.name === 'linked-dir')
    expect(linked?.isDirectory).toBe(true)
    expect(linked?.isSymlink).toBe(true)
    const file = (entries as any[]).find((entry) => entry.name === 'a.txt')
    expect(file).toMatchObject({ isDirectory: false, isSymlink: false })
  })
})
