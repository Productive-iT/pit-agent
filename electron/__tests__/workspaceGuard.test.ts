// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  assertInWorkspace,
  FS_MUTATION_EXTRA_ROOTS,
  isForbiddenPathForm,
  WorkspaceGuardError,
} from '../lib/workspaceGuard'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

describe('workspaceGuard', () => {
  const cleanups: string[] = []
  afterEach(() => {
    for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('allows writes inside the workspace including nested new files', async () => {
    const root = tempDir('pit-wg-in-')
    cleanups.push(root)
    const nested = path.join(root, 'src', 'new', 'file.ts')
    await expect(assertInWorkspace(nested, [root])).resolves.toBe(path.resolve(nested))
    const existing = path.join(root, 'readme.md')
    fs.writeFileSync(existing, 'ok')
    await expect(assertInWorkspace(existing, [root])).resolves.toBe(path.resolve(existing))
  })

  it('rejects paths outside the workspace and .. traversal', async () => {
    const root = tempDir('pit-wg-out-')
    cleanups.push(root)
    const outside = path.join(path.dirname(root), 'outside.txt')
    await expect(assertInWorkspace(outside, [root])).rejects.toMatchObject({ code: 'FS_OUTSIDE_WORKSPACE' })
    await expect(assertInWorkspace(path.join(root, '..', 'leak.txt'), [root])).rejects.toBeInstanceOf(WorkspaceGuardError)
  })

  it('rejects mutations when no workspace is open', async () => {
    await expect(assertInWorkspace(path.join(os.tmpdir(), 'x.txt'), [])).rejects.toMatchObject({ code: 'FS_NO_WORKSPACE' })
    await expect(assertInWorkspace(path.join(os.tmpdir(), 'x.txt'), ['', '  '])).rejects.toMatchObject({ code: 'FS_NO_WORKSPACE' })
  })

  it('rejects UNC and device path forms', () => {
    expect(isForbiddenPathForm('\\\\server\\share\\file.txt')).toBe(true)
    expect(isForbiddenPathForm('//server/share/file.txt')).toBe(true)
    expect(isForbiddenPathForm('\\\\?\\C:\\Windows\\system32')).toBe(true)
    expect(isForbiddenPathForm('\\\\.\\pipe\\pit')).toBe(true)
    expect(isForbiddenPathForm('C:\\Users\\virrd\\project\\a.ts')).toBe(false)
  })

  it('rejects UNC/device targets via assertInWorkspace', async () => {
    const root = tempDir('pit-wg-unc-')
    cleanups.push(root)
    await expect(assertInWorkspace('\\\\server\\share\\x.txt', [root])).rejects.toMatchObject({ code: 'FS_OUTSIDE_WORKSPACE' })
    await expect(assertInWorkspace('\\\\?\\C:\\Windows\\notepad.exe', [root])).rejects.toMatchObject({ code: 'FS_OUTSIDE_WORKSPACE' })
  })

  it('documents that renderer fs mutations have no userData allow-list', () => {
    expect(FS_MUTATION_EXTRA_ROOTS).toEqual([])
  })

  it('rejects deleting a path outside the workspace', async () => {
    const root = tempDir('pit-wg-del-')
    const outsideRoot = tempDir('pit-wg-del-out-')
    cleanups.push(root, outsideRoot)
    const outsideFile = path.join(outsideRoot, 'secret.txt')
    fs.writeFileSync(outsideFile, 'nope')
    await expect(assertInWorkspace(outsideFile, [root])).rejects.toMatchObject({ code: 'FS_OUTSIDE_WORKSPACE' })
  })

  it('accepts win32 case variants of the same workspace path', async () => {
    if (process.platform !== 'win32') return
    const root = tempDir('pit-wg-case-')
    cleanups.push(root)
    const file = path.join(root, 'App.tsx')
    fs.writeFileSync(file, 'export {}')
    const flipped = root.replace(/[A-Za-z]/, (ch) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()))
    await expect(assertInWorkspace(file, [flipped])).resolves.toBe(path.resolve(file))
  })

  const symlinkProbe = (() => {
    const root = tempDir('pit-wg-symlink-probe-')
    const outside = tempDir('pit-wg-symlink-out-')
    const link = path.join(root, 'escape')
    try {
      fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
      return true
    } catch {
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
      return false
    }
  })()

  ;(symlinkProbe ? it : it.skip)('rejects symlink/junction escapes into an outside directory', async () => {
    const root = tempDir('pit-wg-symlink-')
    const outside = tempDir('pit-wg-symlink-target-')
    cleanups.push(root, outside)
    const link = path.join(root, 'escape')
    fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    const viaLink = path.join(link, 'leaked.txt')
    await expect(assertInWorkspace(viaLink, [root])).rejects.toMatchObject({ code: 'FS_OUTSIDE_WORKSPACE' })
  })

  const fileSymlinkProbe = (() => {
    const root = tempDir('pit-wg-filesym-probe-')
    const outside = tempDir('pit-wg-filesym-out-')
    const outsideFile = path.join(outside, 'secret.txt')
    const link = path.join(root, 'alias.txt')
    try {
      fs.writeFileSync(outsideFile, 'secret')
      fs.symlinkSync(outsideFile, link, 'file')
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
      return true
    } catch {
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
      return false
    }
  })()

  ;(fileSymlinkProbe ? it : it.skip)('rejects an in-workspace file symlink that points outside', async () => {
    const root = tempDir('pit-wg-filesym-')
    const outside = tempDir('pit-wg-filesym-target-')
    cleanups.push(root, outside)
    const outsideFile = path.join(outside, 'secret.txt')
    const link = path.join(root, 'alias.txt')
    fs.writeFileSync(outsideFile, 'secret')
    fs.symlinkSync(outsideFile, link, 'file')
    await expect(assertInWorkspace(link, [root])).rejects.toMatchObject({ code: 'FS_OUTSIDE_WORKSPACE' })
  })

  it('keeps an in-workspace editor save target allowed (existing save flow)', async () => {
    const root = tempDir('pit-wg-save-')
    cleanups.push(root)
    const selectedFile = path.join(root, 'src', 'components', 'CodeEditor.tsx')
    fs.mkdirSync(path.dirname(selectedFile), { recursive: true })
    fs.writeFileSync(selectedFile, 'export default function CodeEditor() { return null }\n')
    const allowed = await assertInWorkspace(selectedFile, [root])
    expect(allowed).toBe(path.resolve(selectedFile))
    fs.writeFileSync(allowed, 'export default function CodeEditor() { return null }\n// saved\n')
    expect(fs.readFileSync(allowed, 'utf8')).toContain('// saved')
  })
})
