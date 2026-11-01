import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearMemories, deleteMemory, formatMemoryContext, listMemories, saveMemory, searchMemories } from '../memoryStore'

const dirs: string[] = []
afterEach(async () => {
  const pending = dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  await Promise.all(pending)
})

describe('local memory store', () => {
  async function setup() { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-memory-')); dirs.push(dir); return dir }
  it('supports CRUD and isolates workspace scope', async () => {
    const dir = await setup(); const a = path.join(dir, 'a'); const b = path.join(dir, 'b')
    const one = await saveMemory(dir, { scope: 'workspace', workspace: a, content: 'alpha package script' }); await saveMemory(dir, { scope: 'workspace', workspace: b, content: 'beta package script' }); await saveMemory(dir, { scope: 'global', content: 'shared note' })
    expect((await searchMemories(dir, 'package', a)).map((item) => item.content)).toEqual(['alpha package script']); expect((await listMemories(dir, undefined, a)).length).toBe(2)
    expect((await deleteMemory(dir, one.id)).deleted).toBe(true); expect((await clearMemories(dir, 'workspace', b)).cleared).toBe(1)
    expect((await listMemories(dir, 'global')).map((item) => item.content)).toEqual(['shared note'])
  })
  it('ranks matching workspace notes before unrelated or global notes', async () => {
    const dir = await setup(); const workspace = path.join(dir, 'project')
    await saveMemory(dir, { scope: 'global', content: 'unrelated deployment note' })
    await saveMemory(dir, { scope: 'workspace', workspace, content: 'matching compiler build note' })
    await saveMemory(dir, { scope: 'workspace', workspace, content: 'unrelated calendar note' })
    const result = await searchMemories(dir, 'compiler', workspace)
    expect(result[0].content).toContain('compiler')
  })
  it('rejects secrets and caps prompt injection output', async () => {
    const dir = await setup(); await expect(saveMemory(dir, { content: 'API_KEY=secret' })).rejects.toThrow(); await expect(saveMemory(dir, { content: 'Bearer abcdefghijkl' })).rejects.toThrow()
    for (let i = 0; i < 20; i++) await saveMemory(dir, { content: `normal note ${i} ${'x'.repeat(500)}` })
    const result = await searchMemories(dir, 'normal'); expect(result.reduce((sum, item) => sum + item.content.length, 0)).toBeLessThanOrEqual(6000)
    expect(formatMemoryContext(false, result)).toBe('')
    expect(formatMemoryContext(true, result).length).toBeGreaterThan(0)
  })
})
