import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearMemories, deleteMemory, formatMemoryContext, listMemories, memoryToolDisabledReason, saveMemory, searchMemories } from '../memoryStore'
import { assessToolPolicy, WRITE_TOOLS } from '../toolPolicy'
import { buildContext } from '../../src/lib/agent'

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
  it('keeps memory disabled out of tools and prompt context', () => {
    expect(memoryToolDisabledReason(false)).toBe('Local memory is disabled. Enable it in Settings > Memory.')
    expect(memoryToolDisabledReason(true)).toBeNull()
    expect(buildContext({ workspacePath: '/tmp/project', projectMemory: '', pinnedNotes: '' })).not.toContain('matching compiler')
    expect(WRITE_TOOLS.has('memory_save')).toBe(true); expect(WRITE_TOOLS.has('memory_delete')).toBe(true)
    expect(assessToolPolicy('memory_save', { content: 'note' }, '/tmp/project', 'ask-risky', false, false).needsApproval).toBe(true)
    expect(assessToolPolicy('memory_delete', { id: 'x' }, '/tmp/project', 'ask-risky', false, false).needsApproval).toBe(true)
  })
  it('exports and clears only the chosen scope', async () => {
    const dir = await setup(); const workspace = path.join(dir, 'project')
    await saveMemory(dir, { scope: 'global', content: 'global export' }); await saveMemory(dir, { scope: 'workspace', workspace, content: 'workspace export' })
    expect((await listMemories(dir, 'workspace', workspace)).map((item) => item.content)).toEqual(['workspace export'])
    expect((await listMemories(dir, 'global', workspace)).map((item) => item.content)).toEqual(['global export'])
    await clearMemories(dir, 'workspace', workspace); expect((await listMemories(dir, 'workspace', workspace))).toHaveLength(0); expect((await listMemories(dir, 'global', workspace))).toHaveLength(1)
    await clearMemories(dir, 'global', workspace); expect((await listMemories(dir, 'global', workspace))).toHaveLength(0)
  })
  it('rejects secrets and caps prompt injection output', async () => {
    const dir = await setup(); await expect(saveMemory(dir, { content: 'API_KEY=secret' })).rejects.toThrow(); await expect(saveMemory(dir, { content: 'Bearer abcdefghijkl' })).rejects.toThrow()
    for (let i = 0; i < 20; i++) await saveMemory(dir, { content: `normal note ${i} ${'x'.repeat(500)}` })
    const result = await searchMemories(dir, 'normal'); expect(result.reduce((sum, item) => sum + item.content.length, 0)).toBeLessThanOrEqual(6000)
    expect(formatMemoryContext(false, result)).toBe('')
    expect(formatMemoryContext(true, result).length).toBeGreaterThan(0)
  })
})
