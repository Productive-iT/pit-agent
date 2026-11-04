export interface MemorySettings {
  /** Maximum number of memory entries injected into a request. */
  topK: number
  /** Minimum normalized cosine score for semantic matches. */
  minScore: number
}

export const DEFAULT_MEMORY_SETTINGS: MemorySettings = { topK: 5, minScore: 0.55 }

export function normalizeMemorySettings(input: unknown = undefined): MemorySettings {
  const value = input && typeof input === 'object' ? input as Partial<MemorySettings> : {}
  const topK = Number.isFinite(Number(value.topK)) ? Math.trunc(Number(value.topK)) : DEFAULT_MEMORY_SETTINGS.topK
  const minScore = Number.isFinite(Number(value.minScore)) ? Number(value.minScore) : DEFAULT_MEMORY_SETTINGS.minScore
  return { topK: Math.max(1, Math.min(50, topK)), minScore: Math.max(0, Math.min(1, minScore)) }
}
