/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/** Shared rules for the opt-in local semantic codebase index (#88). */

export const SEMANTIC_INDEX_DEFAULT_MAX_MB = 200
export const SEMANTIC_INDEX_MIN_MAX_MB = 50
export const SEMANTIC_INDEX_MAX_MAX_MB = 1000

export type SemanticIndexState = 'off' | 'idle' | 'indexing' | 'ready' | 'cap-reached' | 'error'

export type SemanticIndexStatus = {
  state: SemanticIndexState
  root: string
  files: number
  total?: number
  chunks?: number
  bytes?: number
  maxMb: number
  modelId?: string
  builtAt?: number
  durationMs?: number
  updatedFiles?: number
  removedFiles?: number
  capReached?: boolean
  message?: string
  error?: string
}

export type SemanticIndexSettings = {
  semanticIndexEnabled?: boolean
  semanticIndexMaxMb?: number
}

export function clampSemanticIndexMaxMb(value: unknown): number {
  const numeric = typeof value === 'string' && !value.trim() ? NaN : Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return SEMANTIC_INDEX_DEFAULT_MAX_MB
  return Math.max(SEMANTIC_INDEX_MIN_MAX_MB, Math.min(SEMANTIC_INDEX_MAX_MAX_MB, Math.round(numeric)))
}

/** Legacy or malformed settings cannot enable the index implicitly. */
export function normalizeSemanticIndexSettings(settings: Record<string, unknown> = {}) {
  return {
    semanticIndexEnabled: settings.semanticIndexEnabled === true,
    semanticIndexMaxMb: clampSemanticIndexMaxMb(settings.semanticIndexMaxMb ?? SEMANTIC_INDEX_DEFAULT_MAX_MB),
  }
}

/** One-line status text for Settings and tests. */
export function semanticIndexStatusText(status: SemanticIndexStatus | null | undefined): string {
  if (!status || status.state === 'off') return 'Off'
  if (status.state === 'idle') return 'No index yet'
  if (status.state === 'indexing') return `Indexing ${status.files}${status.total ? `/${status.total}` : ''}`
  const mb = ((status.bytes || 0) / (1024 * 1024)).toFixed(2)
  if (status.state === 'error') return `Error: ${status.error || 'index unavailable'}`
  if (status.state === 'cap-reached' || status.capReached) return `Cap reached (${status.files} files, ${mb} MB)`
  return `Ready (${status.files} files, ${mb} MB)`
}
