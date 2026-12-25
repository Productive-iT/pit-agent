/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/** IPC handlers for chat @-mentions (#89): resolution through the #75 guard and symbol candidates. */
import { app, ipcMain } from 'electron'
import path from 'node:path'
import { loadRuntimeSettings } from './settings'
import { gitDiffForMention } from './git'
import { resolveContextMentions, type MentionCodebaseHit } from '../mentions'
import { buildRepoSymbolGraph } from '../repoIndex'
import { ensureSemanticIndex, isSemanticIndexExcluded, querySemanticIndex, setSemanticIndexWatchEnabled } from '../semanticIndex'
import { clampMentionBudgetTokens, type ContextMentionRequest } from '../../src/lib/contextMentions'
import { SEMANTIC_INDEX_DEFAULT_MAX_MB, clampSemanticIndexMaxMb } from '../../src/lib/semanticIndexSettings'
import { isPathInsideWorkspace } from '../toolPolicy'

type MentionSymbol = { symbol: string; path: string; line: number }

export function registerMentionHandlers(getWorkspacePath: () => string | null | undefined) {
  let symbolCache: { root: string; at: number; symbols: MentionSymbol[] } | null = null

  ipcMain.handle('contextMentions:resolve', async (_event, payload: { mentions?: ContextMentionRequest[]; query?: string }) => {
    try {
      const workspace = getWorkspacePath()
      if (!workspace || !String(workspace).trim()) return { ok: false, error: 'Open a workspace first.' }
      const settings = await loadRuntimeSettings()
      const budgetTokens = clampMentionBudgetTokens(settings.mentionBudgetTokens)
      const maxMb = clampSemanticIndexMaxMb(settings.semanticIndexMaxMb ?? SEMANTIC_INDEX_DEFAULT_MAX_MB)
      const semanticEnabled = settings.semanticIndexEnabled === true
      const requests = Array.isArray(payload?.mentions) ? payload.mentions : []
      const wantsCodebase = requests.some((item) => item?.kind === 'codebase')
      let codebase: ((query: string, k: number) => Promise<{ hits: MentionCodebaseHit[] } | { error: string }>) | undefined
      if (wantsCodebase) {
        if (!semanticEnabled) {
          codebase = async () => ({ error: '@codebase needs the local semantic codebase index. Enable it in Settings → Context & Rules → Indexing.' })
        } else {
          const options = { userDataDir: app.getPath('userData'), maxMb, isPackaged: app.isPackaged }
          setSemanticIndexWatchEnabled(workspace, true, options)
          const ensured = await ensureSemanticIndex(workspace, options)
          if (ensured.state === 'error') {
            codebase = async () => ({ error: ensured.error || ensured.message || 'The local semantic index is unavailable.' })
          } else if (ensured.state === 'ready' || ensured.state === 'cap-reached') {
            codebase = async (query, k) => {
              const result = await querySemanticIndex(workspace, query, k, options)
              return 'error' in result ? { error: result.error } : { hits: result.hits }
            }
          } else {
            codebase = async () => ({ error: 'The local semantic codebase index is not built yet. Rebuild it in Settings → Context & Rules → Indexing.' })
          }
        }
      }
      return await resolveContextMentions({
        workspace,
        mentions: requests,
        query: typeof payload?.query === 'string' ? payload.query : '',
        budgetTokens,
        maxMb,
        codebase,
        readGitDiff: (scope, filePath) => gitDiffForMention(workspace, scope, filePath),
      })
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('contextMentions:symbols', async () => {
    try {
      const workspace = getWorkspacePath()
      if (!workspace || !String(workspace).trim()) return { symbols: [] }
      const now = Date.now()
      if (symbolCache && symbolCache.root === workspace && now - symbolCache.at < 30_000) return { symbols: symbolCache.symbols }
      const graph = await buildRepoSymbolGraph(workspace)
      const symbols: MentionSymbol[] = []
      for (const definition of graph.definitions) {
        const relative = definition.path.replace(/\\/g, '/')
        const absolute = path.resolve(workspace, relative)
        if (!isPathInsideWorkspace(workspace, absolute)) continue
        if (relative.split('/').some((segment) => segment.startsWith('.'))) continue
        if (isSemanticIndexExcluded(relative)) continue
        symbols.push({ symbol: definition.symbol, path: relative, line: definition.line })
        if (symbols.length >= 3000) break
      }
      symbolCache = { root: workspace, at: now, symbols }
      return { symbols }
    } catch {
      return { symbols: [] }
    }
  })
}
