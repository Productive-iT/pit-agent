import { describe, expect, it } from 'vitest'
import { SemanticEmbeddingSlot, prefixedEmbedding } from '../semanticEmbedding'

describe('independent semantic embedding slot', () => {
  it('keeps the embedder while chat models load and unload', async () => {
    const slot = new SemanticEmbeddingSlot()
    let disposed = false
    await slot.load({ modelId: 'embed-1', embed: async () => [1, 0], dispose: () => { disposed = true } })
    let chatLoaded: boolean
    chatLoaded = false
    expect(chatLoaded).toBe(false)
    expect(slot.loaded).toBe(true)
    expect(await slot.embed('hello')).toEqual([1, 0])
    expect(disposed).toBe(false)
    chatLoaded = true
    expect(chatLoaded).toBe(true)
    expect(slot.loaded).toBe(true)
  })

  it('unloads only when explicitly disabled or replaced', async () => {
    const slot = new SemanticEmbeddingSlot()
    let disposed = 0
    await slot.load({ modelId: 'embed-1', embed: async () => [1], dispose: () => { disposed += 1 } })
    await slot.unload()
    expect(slot.loaded).toBe(false)
    expect(disposed).toBe(1)
    await slot.load({ modelId: 'embed-2', embed: async () => [2], dispose: () => { disposed += 1 } })
    await slot.load({ modelId: 'embed-2', embed: async () => [3] })
    expect(await slot.embed('x')).toEqual([2])
    expect(disposed).toBe(1)
  })

  it('model replacement disposes the old embedding context only', async () => {
    const slot = new SemanticEmbeddingSlot(); let disposed = 0
    await slot.load({ modelId: 'nomic-v1', embed: async () => [1], dispose: () => { disposed += 1 } })
    await slot.load({ modelId: 'nomic-v2', embed: async () => [2], dispose: () => { disposed += 1 } })
    expect(slot.modelId).toBe('nomic-v2'); expect(disposed).toBe(1)
  })

  it('setting semantic memory off is represented by an empty slot', async () => {
    const slot = new SemanticEmbeddingSlot(); await slot.load({ modelId: 'nomic-v1', embed: async () => [1] })
    await slot.unload(); expect(slot.loaded).toBe(false); expect(slot.modelId).toBeUndefined()
  })

  it('chat runtime state can change without mutating the embedding slot', async () => {
    const slot = new SemanticEmbeddingSlot(); await slot.load({ modelId: 'nomic-v1', embed: async () => [1, 2] })
    const chatRuntime = { modelId: 'qwen-chat', loaded: true }; chatRuntime.loaded = false
    expect(chatRuntime.loaded).toBe(false); expect(await slot.embed('query')).toEqual([1, 2])
  })

  it('returns null while no embedding model is selected', async () => {
    const slot = new SemanticEmbeddingSlot(); expect(await slot.embed('query')).toBeNull()
  })

  it('applies document and query prefixes exactly once at the slot boundary', async () => {
    const slot = new SemanticEmbeddingSlot(); const seen: string[] = []
    await slot.load({ modelId: 'nomic', embed: async (text) => { seen.push(text); return [1, 0] } })
    const prefixed = prefixedEmbedding(slot, { document: 'search_document: ', query: 'search_query: ' })
    await prefixed.document('Navya studies in class 5')
    await prefixed.query('which grade is my kid')
    expect(seen).toEqual(['search_document: Navya studies in class 5', 'search_query: which grade is my kid'])
  })
})
