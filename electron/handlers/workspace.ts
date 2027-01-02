/**
 * Workspace roots IPC handlers (#92): get, add folder, remove root.
 * Added folders come from a main-process directory picker and join the trust registry.
 */
import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { WorkspaceStore } from '../lib/workspaceStore'

export function registerWorkspaceHandlers(deps: {
  getMainWindow: () => BrowserWindow | null
  store: WorkspaceStore
  rememberRoot: (rootPath: string) => Promise<void> | void
  broadcast: () => void
}): void {
  const snapshot = () => ({
    workspace: deps.store.get(),
    corrupt: deps.store.isCorrupt(),
    corruptMessage: deps.store.corruptReason(),
  })

  ipcMain.handle('workspace:get', async () => {
    await deps.store.refreshAvailability()
    return snapshot()
  })

  ipcMain.handle('workspace:addRoot', async () => {
    try {
      const window = deps.getMainWindow()
      if (!window || window.isDestroyed()) return { error: 'The main window is not available.' }
      const picked = await dialog.showOpenDialog(window, {
        title: 'Add folder to workspace',
        properties: ['openDirectory'],
      })
      if (picked.canceled || !picked.filePaths[0]) return { cancelled: true }
      const result = await deps.store.addRoot(picked.filePaths[0])
      if (!result.ok) return { error: result.error }
      await deps.rememberRoot(result.root.path)
      deps.broadcast()
      return { workspace: deps.store.get(), root: result.root }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('workspace:removeRoot', async (_event, rootId: unknown) => {
    try {
      if (typeof rootId !== 'string' || !rootId) return { error: 'A root id is required.' }
      const result = await deps.store.removeRoot(rootId)
      if (!result.ok) return { error: result.error }
      deps.broadcast()
      return { workspace: deps.store.get() }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })

  // Explicit recovery for a corrupt workspace.json: keep a backup and reset the workspace.
  ipcMain.handle('workspace:recoverCorrupt', async () => {
    try {
      const result = await deps.store.recoverCorrupt()
      if (!result.ok) return { error: result.error }
      deps.broadcast()
      return { workspace: result.workspace, backupPath: result.backupPath }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })
}
