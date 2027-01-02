/**
 * IPC for workspace search (Search/Replace panel).
 */
import { ipcMain } from 'electron'
import { searchWorkspaceFiles, type WorkspaceSearchResult } from '../lib/workspaceSearch'
import type { WorkspaceSearchOptions } from '../../src/lib/workspaceSearchReplace'
import { workspaceGuardErrorPayload } from '../lib/workspaceGuard'
import { toRootModels, type WorkspaceRootLike } from '../lib/multiRoot'

const controllers = new Map<string, AbortController>()

export function registerWorkspaceSearchHandlers(
  getWorkspacePath: () => string | null | undefined,
  getWorkspaceRoots: () => WorkspaceRootLike[] = () => [],
): void {
  ipcMain.handle('search:workspace', async (_event, options: WorkspaceSearchOptions & { searchId?: string }) => {
    const workspace = getWorkspacePath()
    const roots = toRootModels(getWorkspaceRoots()).map((root) => root.path)
    if (!workspace?.trim() && roots.length === 0) return { error: 'Open a folder before searching.', code: 'FS_NO_WORKSPACE' as const }
    const searchRoots = roots.length ? roots : [String(workspace)]
    const searchId = typeof options?.searchId === 'string' && options.searchId ? options.searchId : `search-${Date.now()}`
    const previous = controllers.get(searchId)
    previous?.abort()
    const controller = new AbortController()
    controllers.set(searchId, controller)
    try {
      const result: WorkspaceSearchResult = await searchWorkspaceFiles(searchRoots, options || { query: '' }, controller.signal)
      return { ...result, searchId }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return { error: 'Search cancelled.', cancelled: true, searchId }
      }
      const guarded = workspaceGuardErrorPayload(error)
      if (guarded) return { ...guarded, searchId }
      return { error: error instanceof Error ? error.message : String(error), searchId }
    } finally {
      if (controllers.get(searchId) === controller) controllers.delete(searchId)
    }
  })

  ipcMain.handle('search:cancel', (_event, searchId: unknown) => {
    if (typeof searchId !== 'string' || !searchId) return { success: false }
    const controller = controllers.get(searchId)
    if (!controller) return { success: true, alreadyDone: true }
    controller.abort()
    controllers.delete(searchId)
    return { success: true }
  })
}
