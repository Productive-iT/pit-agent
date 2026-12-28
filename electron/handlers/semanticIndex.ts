/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/** IPC handlers for the opt-in local semantic codebase index (#88). */
import { app, ipcMain, type BrowserWindow } from 'electron'
import { loadRuntimeSettings } from './settings'
import { createSemanticIndexApi } from '../semanticIndexApi'
import type { SemanticIndexStatus } from '../../src/lib/semanticIndexSettings'
import type { WorkspaceRootInfo } from '../../src/lib/workspaceRoots'

export const SEMANTIC_INDEX_STATUS_CHANNEL = 'semantic-index:status'

export function registerSemanticIndexHandlers(
  getWorkspacePath: () => string | null | undefined,
  getRendererWindows: () => BrowserWindow[],
  getWorkspaceRoots?: () => Array<WorkspaceRootInfo | string>,
) {
  const broadcastStatus = (status: SemanticIndexStatus) => {
    for (const window of getRendererWindows()) {
      try {
        if (!window.isDestroyed()) window.webContents.send(SEMANTIC_INDEX_STATUS_CHANNEL, status)
      } catch { /* a closing window must not break the index */ }
    }
  }
  const api = createSemanticIndexApi({
    userDataDir: app.getPath('userData'),
    getWorkspacePath,
    getWorkspaceRoots,
    loadSettings: () => loadRuntimeSettings(),
    broadcastStatus,
    isPackaged: app.isPackaged,
  })
  ipcMain.handle('semanticIndex:status', () => api.status())
  ipcMain.handle('semanticIndex:rebuild', () => api.rebuild())
  ipcMain.handle('semanticIndex:clear', () => api.clear())
  ipcMain.handle('semanticIndex:query', (_event, text: string, k?: number) => api.query(typeof text === 'string' ? text : '', k))
  return api
}
