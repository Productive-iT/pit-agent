import { describe, expect, it, vi } from 'vitest'
import { applyWorkspaceReplace, isStaleFileContent, undoDiskReplacements } from './workspaceReplaceApply'
import { buildSearchRegExp, findMatchesInContent } from './workspaceSearchReplace'

describe('workspaceReplaceApply', () => {
  it('edits open dirty tabs in the buffer without writeFile', async () => {
    const writeFile = vi.fn()
    const applyToOpenTab = vi.fn()
    const regexp = buildSearchRegExp('old', {})
    const matches = findMatchesInContent('C:/ws/a.ts', 'old value', regexp, 'new', 10)
    const summary = await applyWorkspaceReplace(matches, { query: 'old', replace: 'new' }, {
      openPaths: new Set(['C:/ws/a.ts']),
      getOpenContent: () => 'old value',
      applyToOpenTab,
      readFile: vi.fn(),
      writeFile,
      fingerprints: {},
    })
    expect(writeFile).not.toHaveBeenCalled()
    expect(applyToOpenTab).toHaveBeenCalledWith('C:/ws/a.ts', 'new value')
    expect(summary.results[0]).toMatchObject({ status: 'replaced', wroteDisk: false })
    expect(summary.undoables).toEqual([])
  })

  it('writes closed files and supports undo', async () => {
    const writeFile = vi.fn(async () => ({ success: true as const }))
    const regexp = buildSearchRegExp('old', {})
    const matches = findMatchesInContent('C:/ws/b.ts', 'old value', regexp, 'new', 10)
    const summary = await applyWorkspaceReplace(matches, { query: 'old', replace: 'new' }, {
      openPaths: new Set(),
      getOpenContent: () => undefined,
      applyToOpenTab: vi.fn(),
      readFile: async () => ({ content: 'old value' }),
      writeFile,
      fingerprints: { 'C:/ws/b.ts': { mtimeMs: 1, size: 'old value'.length, hash: 'x' } },
    })
    expect(writeFile).toHaveBeenCalledWith('C:/ws/b.ts', 'new value')
    expect(summary.undoables).toEqual([{ path: 'C:/ws/b.ts', original: 'old value', written: 'new value' }])
    writeFile.mockClear()
    const disk = new Map<string, string>([['C:/ws/b.ts', 'new value']])
    await undoDiskReplacements(
      summary.undoables,
      writeFile,
      async (path) => ({ content: disk.get(path)! }),
    )
    expect(writeFile).toHaveBeenCalledWith('C:/ws/b.ts', 'old value')
  })

  it('undo skips file edited after apply and restores the untouched one', async () => {
    const writeFile = vi.fn(async () => ({ success: true as const }))
    const disk = new Map<string, string>([
      ['C:/ws/changed.ts', 'edited-after-replace'],
      ['C:/ws/ok.ts', 'written-ok'],
    ])
    const results = await undoDiskReplacements(
      [
        { path: 'C:/ws/changed.ts', original: 'original-changed', written: 'written-changed' },
        { path: 'C:/ws/ok.ts', original: 'original-ok', written: 'written-ok' },
      ],
      writeFile,
      async (path) => ({ content: disk.get(path)! }),
    )
    expect(results).toEqual([
      { path: 'C:/ws/ok.ts', status: 'replaced', matchCount: 0, wroteDisk: true },
      {
        path: 'C:/ws/changed.ts',
        status: 'skipped',
        reason: 'File changed after replace.',
        matchCount: 0,
        wroteDisk: false,
      },
    ])
    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(writeFile).toHaveBeenCalledWith('C:/ws/ok.ts', 'original-ok')
  })

  it('skips stale files and reports outside-workspace write failures', async () => {
    const regexp = buildSearchRegExp('old', {})
    const matches = findMatchesInContent('C:/ws/c.ts', 'old value', regexp, 'new', 10)
    expect(isStaleFileContent('changed', matches, { mtimeMs: 1, size: 9, hash: 'x' })).toBe(true)
    const summary = await applyWorkspaceReplace(matches, { query: 'old', replace: 'new' }, {
      openPaths: new Set(),
      getOpenContent: () => undefined,
      applyToOpenTab: vi.fn(),
      readFile: async () => ({ content: 'changed' }),
      writeFile: vi.fn(),
      fingerprints: { 'C:/ws/c.ts': { mtimeMs: 1, size: 9, hash: 'x' } },
    })
    expect(summary.results[0].status).toBe('skipped')

    const blocked = await applyWorkspaceReplace(matches, { query: 'old', replace: 'new' }, {
      openPaths: new Set(),
      getOpenContent: () => undefined,
      applyToOpenTab: vi.fn(),
      readFile: async () => ({ content: 'old value' }),
      writeFile: async () => ({ error: 'Blocked: path is outside the open workspace.', code: 'FS_OUTSIDE_WORKSPACE' }),
      fingerprints: { 'C:/ws/c.ts': { mtimeMs: 1, size: 'old value'.length, hash: 'x' } },
    })
    expect(blocked.results[0].status).toBe('failed')
    expect(blocked.results[0].reason).toMatch(/outside/i)
  })
})
