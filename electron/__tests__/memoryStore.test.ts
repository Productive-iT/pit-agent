import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearMemories, cosine, deleteMemory, exportMemories, formatMemoryContext, listMemories, memoryToolDisabledReason, resetSemanticReembedRateLimitForTests, saveMemory, searchMemories, setSemanticEmbedder, waitForSemanticReembedsForTests } from '../memoryStore'
import { assessToolPolicy, WRITE_TOOLS } from '../toolPolicy'
import { buildContext } from '../../src/lib/agent'

const dirs: string[] = []
afterEach(async () => {
  await waitForSemanticReembedsForTests()
  setSemanticEmbedder(null)
  const pending = dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  await Promise.all(pending)
})

describe('local memory store', () => {
  async function setup() { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-memory-')); dirs.push(dir); return dir }
  it('saves keyword-only immediately when semantic indexing is deferred', async () => {
    const dir = await setup(); setSemanticEmbedder(async () => await new Promise<number[]>(() => {}), 'never')
    const started = Date.now(); const entry = await saveMemory(dir, { scope: 'global', content: 'Office PC is Office-Vir', semantic: false })
    expect(Date.now() - started).toBeLessThan(200); expect(entry.vector).toBeUndefined()
  })
  it('normalizes cosine similarity and rejects zero or mismatched vectors', () => {
    expect(cosine([2, 0], [4, 0])).toBe(1)
    expect(cosine([1, 0], [0, 1])).toBe(0)
    expect(cosine([1], [1, 0])).toBe(0)
    expect(cosine([0, 0], [1, 0])).toBe(0)
  })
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
  it('wires the embedding model for save/query and falls back otherwise', async () => {
    const dir = await setup(); const vectors: Record<string, number[]> = { 'database migration': [1, 0], 'color palette': [0, 1], 'migration': [1, 0] }
    const calls: string[] = []; setSemanticEmbedder((text) => { calls.push(text); return vectors[text] || null }, 'embed-v1')
    await saveMemory(dir, { content: 'database migration' }); await saveMemory(dir, { content: 'color palette' })
    expect((await searchMemories(dir, 'migration', undefined, 8, { semantic: true })).map((item) => item.content)).toEqual(['database migration'])
    expect(calls).toEqual(['database migration', 'color palette', 'migration'])
    expect(await searchMemories(dir, 'migration', undefined, 8, { semantic: true, threshold: 1.1 })).toEqual([])
    setSemanticEmbedder(null)
    expect((await searchMemories(dir, 'migration', undefined, 8, { semantic: true })).map((item) => item.content)).toEqual(['database migration'])
  })
  it('skips vectors from a different embedding model or dimension', async () => {
    const dir = await setup(); setSemanticEmbedder(() => [1, 0], 'embed-v1'); await saveMemory(dir, { content: 'old model note' })
    setSemanticEmbedder(() => [1, 0, 0], 'embed-v2')
    expect((await searchMemories(dir, 'old model note', undefined, 8, { semantic: true })).map((entry) => entry.content)).toEqual(['old model note'])
    setSemanticEmbedder(() => [1, 0], 'embed-v1'); const sameModel = await saveMemory(dir, { content: 'same model note' }); expect(sameModel.vectorModelId).toBe('embed-v1')
    setSemanticEmbedder(() => [1, 0, 0], 'embed-v1'); expect((await searchMemories(dir, 'same model note', undefined, 8, { semantic: true })).map((entry) => entry.content)).toEqual(['same model note', 'old model note'])
  })
  it('does not call the embedder when semantic memory is explicitly off', async () => {
    const dir = await setup(); let calls = 0; setSemanticEmbedder(() => { calls++; return [1, 0] }, 'embed-v1')
    await saveMemory(dir, { content: 'plain note', semantic: false })
    expect(calls).toBe(0)
    expect((await searchMemories(dir, 'plain note', undefined, 8, { semantic: false })).length).toBe(1)
  })
  it('filters semantic results by normalized score and caps the context at topK', async () => {
    const dir = await setup(); const queryVector = [1, 0]
    const vectors: Record<string, number[]> = {
      'My daughter Navya studies in class 5': [0.676, Math.sqrt(1 - 0.676 ** 2)],
      'Prefer Hindi replies': [0.515, Math.sqrt(1 - 0.515 ** 2)],
      'Office PC is Office-Vir': [0.497, Math.sqrt(1 - 0.497 ** 2)],
    }
    setSemanticEmbedder((text) => vectors[text] || queryVector, 'nomic', () => queryVector)
    await saveMemory(dir, { content: 'My daughter Navya studies in class 5' })
    await saveMemory(dir, { content: 'Prefer Hindi replies' })
    await saveMemory(dir, { content: 'Office PC is Office-Vir' })
    expect((await searchMemories(dir, 'which grade is my kid', undefined, 8, { semantic: true, topK: 5, threshold: 0.55 })).map((entry) => entry.content)).toEqual(['My daughter Navya studies in class 5'])
    expect((await searchMemories(dir, '', undefined, 8, { semantic: false, topK: 1 })).length).toBe(1)
  })
  it('caps keyword-only fallback at topK', async () => {
    const dir = await setup()
    for (let i = 0; i < 6; i++) await saveMemory(dir, { content: `keyword note ${i}` })
    expect((await searchMemories(dir, 'keyword', undefined, 8, { semantic: false, topK: 3 })).length).toBe(3)
  })
  it('uses separate document and query prefixes for embedding models', async () => {
    const dir = await setup(); const calls: string[] = []
    setSemanticEmbedder((text) => { calls.push(`d:${text}`); return [1, 0] }, 'nomic', (text) => { calls.push(`q:${text}`); return [1, 0] })
    await saveMemory(dir, { content: 'Navya studies in class 5' })
    await searchMemories(dir, 'which grade is my kid', undefined, 8, { semantic: true })
    expect(calls).toEqual(['d:Navya studies in class 5', 'q:which grade is my kid'])
  })
  it('re-embeds mismatched entries in the background with a rate cap', async () => {
    const dir = await setup(); resetSemanticReembedRateLimitForTests(); let calls = 0
    setSemanticEmbedder(() => { calls++; return [1, 0] }, 'embed-v1')
    for (let i = 0; i < 6; i++) await saveMemory(dir, { content: `old note ${i}`, semantic: false })
    await searchMemories(dir, 'old note', undefined, 8, { semantic: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toBeGreaterThan(0)
    expect(calls).toBeLessThanOrEqual(9)
  })
  it('clears vectors and excludes them from exports', async () => {
    const dir = await setup(); setSemanticEmbedder(() => [1, 0]); const entry = await saveMemory(dir, { content: 'vector note' })
    expect(entry.vector).toEqual([1, 0]); expect(Object.keys((await exportMemories(dir))[0])).not.toContain('vector')
    await clearMemories(dir); expect((await listMemories(dir))[0]?.vector).toBeUndefined()
  })
})
