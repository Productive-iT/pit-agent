// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { loadGlobalNotes, loadProjectMemory, loadProjectNotes, saveGlobalNotes, saveProjectNotes } from '../projectMemoryStore'

let root: string
let store: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-memory-'))
  store = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-memory-store-'))
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'vitest' }, dependencies: { react: '1' } }))
  fs.writeFileSync(path.join(root, 'README.md'), '# Demo\nLocal project.')
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(store, { recursive: true, force: true })
})

describe('project memory', () => {
  it('stores redacted global notes locally', async () => {
    const notes = await saveGlobalNotes(store, 'token sk-test-secret')
    expect(notes.content).toContain('[redacted-token]')
    expect(notes.content).not.toContain('sk-test-secret')
    expect((await loadGlobalNotes(store)).content).toContain('[redacted-token]')
  })
  it('returns empty global notes when no file exists', async () => { expect((await loadGlobalNotes(store)).content).toBe('') })
  it('truncates global notes to a bounded local size', async () => { const notes = await saveGlobalNotes(store, 'x'.repeat(20_000)); expect(notes.content.length).toBe(12_000) })
  it('builds and caches a local repository summary', async () => {
    const first = await loadProjectMemory(store, root)
    const second = await loadProjectMemory(store, root)
    expect(first.content).toContain('Package: demo')
    expect(first.content).toContain('test=vitest')
    expect(second.fingerprint).toBe(first.fingerprint)
    expect(second.updatedAt).toBe(first.updatedAt)
  })

  it('persists versioned project notes separately and bounds their size', async () => {
    const saved = await saveProjectNotes(store, root, 'Keep the public API stable')
    expect(saved.version).toBe(1)
    expect((await loadProjectNotes(store, root)).content).toBe('Keep the public API stable')
    await saveProjectNotes(store, root, 'x'.repeat(20_000))
    expect((await loadProjectNotes(store, root)).content).toHaveLength(12_000)
  })

  it('redacts key-shaped values before memory can reach a model context', async () => {
    fs.writeFileSync(path.join(root, 'AGENTS.md'), 'API_KEY=hidden-memory-value')
    const memory = await loadProjectMemory(store, root, true)
    expect(memory.content).toMatch(/\[redacted(?:-key-value)?\]/)
    expect(memory.content).not.toContain('hidden-memory-value')
  })
  it('does not mangle normal package, script, or README content', async () => {
    const memory = await loadProjectMemory(store, root, true)
    expect(memory.content).toContain('Package: demo')
    expect(memory.content).toContain('test=vitest')
    expect(memory.content).toContain('Local project.')
    expect(memory.content).not.toContain('[redacted-key-value]')
  })
})
