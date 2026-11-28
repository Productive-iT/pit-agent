import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { searchWorkspaceFiles, WORKSPACE_SEARCH_MAX_FILE_BYTES } from '../lib/workspaceSearch'

describe('searchWorkspaceFiles', () => {
  const roots: string[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
  })

  function makeRoot(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-ws-search-'))
    roots.push(root)
    return root
  }

  it('respects gitignore and include globs; skips large/binary-ish non-text', async () => {
    const root = makeRoot()
    fs.writeFileSync(path.join(root, '.gitignore'), 'ignored.ts\n')
    fs.mkdirSync(path.join(root, 'src'))
    fs.writeFileSync(path.join(root, 'src', 'keep.ts'), 'const alpha = 1\n')
    fs.writeFileSync(path.join(root, 'src', 'skip.md'), 'alpha in markdown\n')
    fs.writeFileSync(path.join(root, 'ignored.ts'), 'alpha ignored\n')
    fs.writeFileSync(path.join(root, 'src', 'big.ts'), 'x'.repeat(WORKSPACE_SEARCH_MAX_FILE_BYTES + 10))
    fs.writeFileSync(path.join(root, 'src', 'bin.dat'), Buffer.from([0, 1, 2, 3, 4]))

    const result = await searchWorkspaceFiles(root, {
      query: 'alpha',
      includeGlobs: ['**/*.ts'],
      limit: 50,
    })
    expect(result.matches.every((match) => match.path.endsWith('keep.ts'))).toBe(true)
    expect(result.matches.length).toBeGreaterThan(0)
    expect(result.skipped.some((item) => item.reason === 'large')).toBe(true)
    expect(result.skipped.some((item) => item.reason === 'ignored' || item.path.includes('ignored.ts'))).toBe(true)
  })

  it('cancels an in-flight search', async () => {
    const root = makeRoot()
    fs.mkdirSync(path.join(root, 'src'))
    for (let i = 0; i < 80; i++) fs.writeFileSync(path.join(root, 'src', `f${i}.ts`), `const marker_${i} = ${i}\n`.repeat(40))
    const controller = new AbortController()
    const pending = searchWorkspaceFiles(root, { query: 'marker', limit: 5000 }, controller.signal)
    queueMicrotask(() => controller.abort())
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})
