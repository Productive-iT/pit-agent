/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Workspace-scoped API for the semantic codebase index (#88) and the repo_search
 * semantic/keyword switch. No Electron imports, so it is unit-testable.
 */
import { SEMANTIC_INDEX_DEFAULT_MAX_MB, clampSemanticIndexMaxMb, type SemanticIndexStatus } from '../src/lib/semanticIndexSettings'
import { searchRepo, startRepoIndexWatcher } from './repoIndex'
import {
  SEMANTIC_DEFAULT_K,
  clearSemanticIndex,
  disableSemanticIndex,
  ensureSemanticIndex,
  querySemanticIndex,
  readSemanticIndexStatus,
  rebuildSemanticIndex,
  setSemanticIndexWatchEnabled,
  type SemanticIndexHit,
  type SemanticIndexOptions,
} from './semanticIndex'

export const SEMANTIC_INDEX_DISABLED_MESSAGE = 'Semantic codebase index is disabled. Enable it in Settings → Context & Rules → Indexing.'
export const SEMANTIC_INDEX_NO_WORKSPACE_MESSAGE = 'Open a workspace first.'

export type SemanticIndexApiDeps = {
  userDataDir: string
  getWorkspacePath: () => string | null | undefined
  loadSettings: () => Promise<Record<string, any>>
  broadcastStatus?: (status: SemanticIndexStatus) => void
  isPackaged?: boolean
}

export type SemanticIndexQueryResponse = { ok: true; hits: SemanticIndexHit[]; modelId?: string; root: string } | { ok: false; error: string }
export type SemanticIndexStatusResponse = { ok: true; status: SemanticIndexStatus } | { ok: false; error: string }

export function createSemanticIndexApi(deps: SemanticIndexApiDeps) {
  let lastAppliedSignature = ''

  const workspace = (): string => {
    const root = deps.getWorkspacePath()
    return typeof root === 'string' && root.trim() ? root : ''
  }
  const optionsFor = async () => {
    const settings = await deps.loadSettings()
    return {
      settings,
      maxMb: clampSemanticIndexMaxMb(settings.semanticIndexMaxMb ?? SEMANTIC_INDEX_DEFAULT_MAX_MB),
      root: workspace(),
      enabled: settings.semanticIndexEnabled === true,
    }
  }
  const indexOptions = (maxMb: number): SemanticIndexOptions => ({ userDataDir: deps.userDataDir, maxMb, onStatus: deps.broadcastStatus, isPackaged: deps.isPackaged })
  const activateWatcher = (root: string, options: SemanticIndexOptions) => {
    setSemanticIndexWatchEnabled(root, true, options)
    void startRepoIndexWatcher(root).catch(() => {})
  }

  async function status(): Promise<SemanticIndexStatus> {
    const { maxMb, root, enabled } = await optionsFor()
    if (!enabled || !root) return { state: 'off', root, files: 0, maxMb }
    return readSemanticIndexStatus(root, indexOptions(maxMb))
  }

  async function rebuild(): Promise<SemanticIndexStatusResponse> {
    const { maxMb, root, enabled } = await optionsFor()
    if (!enabled) return { ok: false, error: SEMANTIC_INDEX_DISABLED_MESSAGE }
    if (!root) return { ok: false, error: SEMANTIC_INDEX_NO_WORKSPACE_MESSAGE }
    const options = indexOptions(maxMb)
    activateWatcher(root, options)
    return { ok: true, status: await rebuildSemanticIndex(root, { ...options, force: true }) }
  }

  async function clear(): Promise<SemanticIndexStatusResponse & { success?: true }> {
    // Deleting local index data is always allowed, even when the toggle is off.
    const { maxMb, root } = await optionsFor()
    if (!root) return { ok: false, error: SEMANTIC_INDEX_NO_WORKSPACE_MESSAGE }
    const cleared = await clearSemanticIndex(root, indexOptions(maxMb))
    return { ok: true, success: true, status: cleared }
  }

  async function query(text: string, k?: number): Promise<SemanticIndexQueryResponse> {
    const { maxMb, root, enabled } = await optionsFor()
    if (!enabled) return { ok: false, error: SEMANTIC_INDEX_DISABLED_MESSAGE }
    if (!root) return { ok: false, error: SEMANTIC_INDEX_NO_WORKSPACE_MESSAGE }
    const options = indexOptions(maxMb)
    activateWatcher(root, options)
    const ensured = await ensureSemanticIndex(root, options)
    if (ensured.state === 'error') return { ok: false, error: ensured.error || ensured.message || 'Semantic index is unavailable.' }
    if (ensured.state === 'idle' || ensured.state === 'off') return { ok: false, error: 'Semantic index is not built yet.' }
    const result = await querySemanticIndex(root, text, k, options)
    if ('error' in result) return { ok: false, error: result.error }
    return { ok: true, hits: result.hits, modelId: result.modelId, root }
  }

  /** Apply settings/workspace changes after a settings save or workspace switch. */
  async function applySettings(): Promise<void> {
    const { maxMb, root, enabled } = await optionsFor()
    const active = enabled && !!root
    const signature = `${active ? 'on' : 'off'}|${root}|${maxMb}`
    if (signature === lastAppliedSignature) return
    lastAppliedSignature = signature
    if (!root) return
    const options = indexOptions(maxMb)
    if (!active) {
      disableSemanticIndex(root, options)
      return
    }
    activateWatcher(root, options)
    // Incremental rescan reuses unchanged files and re-embeds only changed ones.
    void rebuildSemanticIndex(root, { ...options, force: false }).catch(() => {})
  }

  return { status, rebuild, clear, query, applySettings }
}

export type SemanticIndexApi = ReturnType<typeof createSemanticIndexApi>

/**
 * `repo_search` tool behavior: semantic top-k when the index is enabled and ready,
 * keyword search otherwise (or when the embedding model is unavailable).
 */
export async function searchRepoWithSemantic(options: {
  root: string
  query: string
  limit?: number
  settings: { semanticIndexEnabled?: boolean; semanticIndexMaxMb?: number }
  userDataDir: string
  isPackaged?: boolean
}): Promise<{ result: string; mode: 'semantic' | 'keyword'; fallbackReason?: string }> {
  const root = options.root
  const query = String(options.query || '').trim()
  const limit = Math.max(1, Math.trunc(Number(options.limit || 30)))
  let fallbackReason: string | undefined
  if (options.settings.semanticIndexEnabled === true && query) {
    try {
      const maxMb = clampSemanticIndexMaxMb(options.settings.semanticIndexMaxMb ?? SEMANTIC_INDEX_DEFAULT_MAX_MB)
      const indexOptions: SemanticIndexOptions = { userDataDir: options.userDataDir, maxMb, isPackaged: options.isPackaged }
      setSemanticIndexWatchEnabled(root, true, indexOptions)
      const ensured = await ensureSemanticIndex(root, indexOptions)
      if (ensured.state === 'error') {
        fallbackReason = ensured.error || ensured.message || 'Semantic index unavailable.'
      } else if (ensured.state === 'ready' || ensured.state === 'cap-reached') {
        const result = await querySemanticIndex(root, query, Math.min(limit, SEMANTIC_DEFAULT_K), indexOptions)
        if ('error' in result) fallbackReason = result.error
        else if (result.hits.length > 0) {
          const lines = result.hits.map((hit, index) => [`${index + 1}. ${hit.path}:${hit.startLine}-${hit.endLine} score=${hit.score} reason=semantic`, hit.snippet].join('\n'))
          return { result: `Repo search for "${query}" (${lines.length} hits, semantic index):\n\n${lines.join('\n\n')}`, mode: 'semantic' }
        }
      } else if (ensured.state === 'idle' || ensured.state === 'off') {
        fallbackReason = 'Semantic index is not built yet.'
      }
    } catch (error) {
      fallbackReason = error instanceof Error ? error.message : String(error)
    }
  }
  const hits = await searchRepo(root, query, limit)
  const lines = hits.map((hit, index) => [`${index + 1}. ${hit.path}:${hit.line} score=${hit.score} reason=${hit.reason}`, hit.snippet].join('\n'))
  const suffix = fallbackReason ? `, keyword fallback` : ''
  return {
    result: lines.length ? `Repo search for "${query}" (${lines.length} hits${suffix}):\n\n${lines.join('\n\n')}` : 'No matches found.',
    mode: 'keyword',
    ...(fallbackReason ? { fallbackReason } : {}),
  }
}
