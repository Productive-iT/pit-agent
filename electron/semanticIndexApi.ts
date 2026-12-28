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
import type { WorkspaceRootInfo } from '../src/lib/workspaceRoots'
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
  /** Optional multi-root getter (#92); every root keeps its own sha256(root) index. */
  getWorkspaceRoots?: () => Array<WorkspaceRootInfo | string>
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
  const roots = (): WorkspaceRootInfo[] => {
    const provided = deps.getWorkspaceRoots?.() || []
    const models: WorkspaceRootInfo[] = []
    for (const item of provided) {
      if (typeof item === 'string') {
        if (item.trim()) models.push({ id: `root-${models.length + 1}`, path: item, name: item.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || item })
      } else if (item && typeof item.path === 'string' && item.path.trim()) {
        models.push(item)
      }
    }
    if (models.length) return models
    const single = workspace()
    return single ? [{ id: 'root-1', path: single, name: single.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || single }] : []
  }
  const optionsFor = async () => {
    const settings = await deps.loadSettings()
    const models = roots()
    return {
      settings,
      maxMb: clampSemanticIndexMaxMb(settings.semanticIndexMaxMb ?? SEMANTIC_INDEX_DEFAULT_MAX_MB),
      root: models[0]?.path || '',
      roots: models,
      enabled: settings.semanticIndexEnabled === true,
    }
  }
  const indexOptions = (maxMb: number): SemanticIndexOptions => ({ userDataDir: deps.userDataDir, maxMb, onStatus: deps.broadcastStatus, isPackaged: deps.isPackaged })
  const activateWatcher = (root: string, options: SemanticIndexOptions) => {
    setSemanticIndexWatchEnabled(root, true, options)
    void startRepoIndexWatcher(root).catch(() => {})
  }

  async function status(): Promise<SemanticIndexStatus> {
    const { maxMb, root, roots: models, enabled } = await optionsFor()
    if (!enabled || !root) return { state: 'off', root, files: 0, maxMb }
    if (models.length <= 1) return readSemanticIndexStatus(root, indexOptions(maxMb))
    const statuses = await Promise.all(models.map((model) => readSemanticIndexStatus(model.path, indexOptions(maxMb))))
    const files = statuses.reduce((sum, item) => sum + (item.files || 0), 0)
    const primary = statuses.find((item) => item.state !== 'off') || statuses[0]
    return { ...primary, root, files, maxMb }
  }

  async function rebuild(): Promise<SemanticIndexStatusResponse> {
    const { maxMb, root, roots: models, enabled } = await optionsFor()
    if (!enabled) return { ok: false, error: SEMANTIC_INDEX_DISABLED_MESSAGE }
    if (!root) return { ok: false, error: SEMANTIC_INDEX_NO_WORKSPACE_MESSAGE }
    const options = indexOptions(maxMb)
    let last: SemanticIndexStatus | null = null
    for (const model of models) {
      activateWatcher(model.path, options)
      last = await rebuildSemanticIndex(model.path, { ...options, force: true })
      if (last.state === 'error') return { ok: true, status: last }
    }
    return { ok: true, status: last || (await status()) }
  }

  async function clear(): Promise<SemanticIndexStatusResponse & { success?: true }> {
    // Deleting local index data is always allowed, even when the toggle is off.
    const { maxMb, root, roots: models } = await optionsFor()
    if (!root) return { ok: false, error: SEMANTIC_INDEX_NO_WORKSPACE_MESSAGE }
    let cleared: SemanticIndexStatus | null = null
    for (const model of models) cleared = await clearSemanticIndex(model.path, indexOptions(maxMb))
    return { ok: true, success: true, status: cleared || (await status()) }
  }

  async function query(text: string, k?: number): Promise<SemanticIndexQueryResponse> {
    const { maxMb, root, roots: models, enabled } = await optionsFor()
    if (!enabled) return { ok: false, error: SEMANTIC_INDEX_DISABLED_MESSAGE }
    if (!root) return { ok: false, error: SEMANTIC_INDEX_NO_WORKSPACE_MESSAGE }
    const options = indexOptions(maxMb)
    const topK = Math.max(1, Math.trunc(Number(k || SEMANTIC_DEFAULT_K)))
    const merged: SemanticIndexHit[] = []
    let modelId: string | undefined
    let firstError: string | null = null
    for (const model of models) {
      activateWatcher(model.path, options)
      const ensured = await ensureSemanticIndex(model.path, options)
      if (ensured.state === 'error') { firstError = firstError || ensured.error || ensured.message || 'Semantic index is unavailable.'; continue }
      if (ensured.state === 'idle' || ensured.state === 'off') { firstError = firstError || 'Semantic index is not built yet.'; continue }
      const result = await querySemanticIndex(model.path, text, topK, options)
      if ('error' in result) { firstError = firstError || result.error; continue }
      modelId = modelId || result.modelId
      const label = models.length > 1 ? model.name : ''
      for (const hit of result.hits) merged.push(label && !hit.path.startsWith(`${label}/`) ? { ...hit, path: `${label}/${hit.path}` } : hit)
    }
    if (merged.length === 0) return { ok: false, error: firstError || 'Semantic index is not built yet.' }
    merged.sort((left, right) => right.score - left.score)
    return { ok: true, hits: merged.slice(0, topK), modelId, root }
  }

  /** Apply settings/workspace changes after a settings save or workspace switch. */
  async function applySettings(): Promise<void> {
    const { maxMb, root, roots: models, enabled } = await optionsFor()
    const active = enabled && !!root
    const signature = `${active ? 'on' : 'off'}|${models.map((model) => model.path).join('|')}|${maxMb}`
    if (signature === lastAppliedSignature) return
    lastAppliedSignature = signature
    if (!root) return
    const options = indexOptions(maxMb)
    for (const model of models) {
      if (!active) {
        disableSemanticIndex(model.path, options)
        continue
      }
      activateWatcher(model.path, options)
      // Incremental rescan reuses unchanged files and re-embeds only changed ones.
      void rebuildSemanticIndex(model.path, { ...options, force: false }).catch(() => {})
    }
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
