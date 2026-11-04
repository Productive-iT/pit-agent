import { describe, expect, it } from 'vitest'
import { DEFAULT_MEMORY_SETTINGS, normalizeMemorySettings } from './memorySettings'

describe('memory retrieval settings', () => {
  it('uses the requested defaults', () => {
    expect(normalizeMemorySettings(undefined)).toEqual(DEFAULT_MEMORY_SETTINGS)
  })

  it('normalizes and persists bounded values', () => {
    const saved = { memory: { topK: 9, minScore: 0.7 } }
    const reloaded = JSON.parse(JSON.stringify(saved)) as { memory: unknown }
    expect(normalizeMemorySettings(reloaded.memory)).toEqual({ topK: 9, minScore: 0.7 })
    expect(normalizeMemorySettings({ topK: 0, minScore: 4 })).toEqual({ topK: 1, minScore: 1 })
  })
})
