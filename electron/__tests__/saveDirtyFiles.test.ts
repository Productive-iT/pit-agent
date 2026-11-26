import { describe, expect, it, vi } from 'vitest'
import { saveDirtyFileSnapshots } from '../lib/saveDirtyFiles'
import { WorkspaceGuardError } from '../lib/workspaceGuard'

describe('saveDirtyFileSnapshots', () => {
  it('writes every dirty file through assertInWorkspace', async () => {
    const assertInWorkspace = vi.fn(async (target: string) => target)
    const writeFile = vi.fn(async () => undefined)
    const result = await saveDirtyFileSnapshots(
      [
        { path: 'C:/ws/a.ts', content: 'a2' },
        { path: 'C:/ws/b.ts', content: 'b2' },
      ],
      'C:/ws',
      assertInWorkspace,
      writeFile,
    )
    expect(result).toEqual({ ok: true })
    expect(assertInWorkspace).toHaveBeenCalledTimes(2)
    expect(writeFile).toHaveBeenCalledWith('C:/ws/a.ts', 'a2', 'utf8')
    expect(writeFile).toHaveBeenCalledWith('C:/ws/b.ts', 'b2', 'utf8')
  })

  it('cancels remaining writes when one file fails and reports the path', async () => {
    const assertInWorkspace = vi.fn(async (target: string) => {
      if (target.includes('b.ts')) throw new WorkspaceGuardError('FS_OUTSIDE_WORKSPACE', 'Blocked: path is outside the open workspace.')
      return target
    })
    const writeFile = vi.fn(async () => undefined)
    const result = await saveDirtyFileSnapshots(
      [
        { path: 'C:/ws/a.ts', content: 'a2' },
        { path: 'C:/ws/b.ts', content: 'b2' },
        { path: 'C:/ws/c.ts', content: 'c2' },
      ],
      'C:/ws',
      assertInWorkspace,
      writeFile,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.path).toBe('C:/ws/b.ts')
      expect(result.error).toMatch(/blocked|FS_OUTSIDE_WORKSPACE|outside/i)
    }
    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(writeFile).toHaveBeenCalledWith('C:/ws/a.ts', 'a2', 'utf8')
  })
})
