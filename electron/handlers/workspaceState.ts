/** IPC for local project memory and resumable file checkpoints. */
import { app, ipcMain } from 'electron'
import path from 'path'
import { listCheckpointSummaries, restoreCheckpoint } from '../checkpointStore'
import { loadGlobalNotes, loadProjectMemory, loadProjectNotes, saveGlobalNotes, saveProjectNotes } from '../projectMemoryStore'
import { loadWorkspaceRules } from '../workspaceRules'
import { clearMemories, deleteMemory, exportMemories, listMemories, memoryToolDisabledReason, saveMemory, searchMemories, semanticMemoryStatus } from '../memoryStore'
import { loadRuntimeSettings } from './settings'
import { ensureSemanticEmbeddingInBackground, semanticLoadNoticeForUi } from '../localModels'
import { normalizeMemorySettings } from '../../src/lib/memorySettings'
import { toRootModels, type WorkspaceRootLike } from '../lib/multiRoot'

const checkpointsDir = () => path.join(app.getPath('userData'), 'checkpoints')
const memoriesDir = () => path.join(app.getPath('userData'), 'project-memory')
const notesDir = () => path.join(app.getPath('userData'), 'project-notes')
const memoryDir = () => path.join(app.getPath('userData'), 'memory')

export function registerWorkspaceStateHandlers(
  getWorkspacePath: () => string | null | undefined = () => null,
  getWorkspaceRoots: () => WorkspaceRootLike[] = () => [],
) {
  ipcMain.handle('projectMemory:load', async (_event, workspace: string, force = false) => {
    try {
      if (!workspace) throw new Error('Open a workspace first')
      return await loadProjectMemory(memoriesDir(), workspace, force)
    } catch (err: any) {
      return { error: err?.message || String(err) }
    }
  })

  ipcMain.handle('projectNotes:load', async (_event, workspace: string) => {
    try {
      if (!workspace) throw new Error('Open a workspace first')
      return await loadProjectNotes(notesDir(), workspace)
    } catch (err: any) {
      return { error: err?.message || String(err) }
    }
  })

  ipcMain.handle('projectNotes:save', async (_event, workspace: string, content: string) => {
    try {
      if (!workspace) throw new Error('Open a workspace first')
      return await saveProjectNotes(notesDir(), workspace, typeof content === 'string' ? content : '')
    } catch (err: any) {
      return { error: err?.message || String(err) }
    }
  })
  ipcMain.handle('globalNotes:load', async () => loadGlobalNotes(notesDir()))
  ipcMain.handle('globalNotes:save', async (_event, content: string) => saveGlobalNotes(notesDir(), typeof content === 'string' ? content : ''))
  ipcMain.handle('memory:list', async (_event, scope?: 'global' | 'workspace', workspace?: string) => listMemories(memoryDir(), scope, workspace))
  ipcMain.handle('memory:search', async (_event, query: string, workspace?: string) => {
    const settings = await loadRuntimeSettings()
    const disabled = memoryToolDisabledReason(settings.memoryEnabled === true)
    if (disabled) return { error: disabled }
    if (settings.semanticMemoryEnabled === true) ensureSemanticEmbeddingInBackground()
    const memory = normalizeMemorySettings(settings.memory)
    return searchMemories(memoryDir(), typeof query === 'string' ? query : '', workspace, memory.topK, { semantic: settings.semanticMemoryEnabled === true, topK: memory.topK, threshold: memory.minScore })
  })
  ipcMain.handle('memory:save', async (_event, input: { id?: string; scope?: 'global' | 'workspace'; workspace?: string; content: string; semantic?: boolean }) => {
    try {
      const settings = await loadRuntimeSettings()
      const entry = await saveMemory(memoryDir(), { ...input, semantic: false })
      if (settings.semanticMemoryEnabled === true) ensureSemanticEmbeddingInBackground()
      return { ...entry, indexing: settings.semanticMemoryEnabled === true, notice: semanticLoadNoticeForUi() || undefined }
    } catch (error: any) { return { error: error?.message || String(error) } }
  })
  ipcMain.handle('memory:delete', async (_event, id: string) => deleteMemory(memoryDir(), String(id || '')))
  ipcMain.handle('memory:clear', async (_event, scope?: 'global' | 'workspace', workspace?: string) => clearMemories(memoryDir(), scope, workspace))
  ipcMain.handle('memory:export', async (_event, scope?: 'global' | 'workspace', workspace?: string) => exportMemories(memoryDir(), scope, workspace))
  ipcMain.handle('memory:semanticStatus', async () => { ensureSemanticEmbeddingInBackground(); return { ...semanticMemoryStatus(), notice: semanticLoadNoticeForUi() || undefined } })

  ipcMain.handle('workspaceRules:load', async (_event, workspace: string, mentions: string[] = []) => {
    try {
      if (!workspace) throw new Error('Open a workspace first')
      return await loadWorkspaceRules(workspace, Array.isArray(mentions) ? mentions.slice(0, 40) : [])
    } catch (err: any) {
      return { error: err?.message || String(err) }
    }
  })

  ipcMain.handle('checkpoints:list', async (_event, sessionId: string) => {
    try {
      return await listCheckpointSummaries(checkpointsDir(), sessionId)
    } catch (err: any) {
      return { error: err?.message || String(err) }
    }
  })

  ipcMain.handle('checkpoints:restore', async (_event, sessionId: string, checkpointId: string) => {
    try {
      // Restore is a file mutation. Use only the main-process active workspace from #75;
      // renderer-supplied arguments are ignored, and no workspace means no restore.
      const activeWorkspace = getWorkspacePath()
      const roots = toRootModels(getWorkspaceRoots()).map((root) => root.path)
      const workspace = typeof activeWorkspace === 'string' && activeWorkspace.trim() ? activeWorkspace : (roots[0] || null)
      const restored = await restoreCheckpoint(checkpointsDir(), sessionId, checkpointId, { workspace, roots })
      return {
        success: true,
        restored: restored.restored,
        removed: restored.removed,
        skipped: restored.skipped,
        workspace: restored.checkpoint.workspace,
      }
    } catch (err: any) {
      return { error: err?.message || String(err) }
    }
  })
}
