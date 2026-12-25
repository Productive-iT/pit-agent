/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Conversation persistence IPC handlers.
 * Sessions live in `<userData>/conversations/<sessionId>.json` on the user's machine.
 */
import { app, dialog, ipcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import { deleteConversation, isValidSessionId, listConversations, normalizeConversation, readConversation, redactSecrets, saveConversation } from '../conversationStore'
import { createFolder, deleteFolder, listFolders, moveConversation, pinConversation, pinFolder, renameFolder } from '../conversationFolders'
import { loadConfiguredApiKeys } from './settings'
import { APP_NAME } from '../../shared/brand'

const conversationsDir = () => path.join(app.getPath('userData'), 'conversations')

export function registerConversationHandlers() {
  ipcMain.handle('conversations:save', async (_event, session: {
    id: string
    title?: string
    createdAt?: number
    messages: unknown[]
    branches?: unknown[]
    activeBranchId?: string
    pinned?: boolean
    pinnedAt?: number
    folderId?: string | null
    personaId?: string
    summary?: string
    resume?: Record<string, unknown>
  }) => {
    try {
      const saved = await saveConversation(conversationsDir(), session, await loadConfiguredApiKeys())
      return { success: true, id: saved.id, updatedAt: saved.updatedAt }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('conversations:update', async (_event, id: string, patch: { title?: string; pinned?: boolean }) => {
    try {
      const existing = await readConversation(conversationsDir(), id)
      if (!existing) throw new Error('Conversation not found')
      const next = { ...existing, ...patch }
      if (patch.pinned === true && !existing.pinned) next.pinnedAt = Date.now()
      const saved = await saveConversation(conversationsDir(), next, await loadConfiguredApiKeys())
      return saved
    } catch (err: any) {
      return { error: err.message }
    }
  })

  // Chat folders and pins (#90). The folder store is validated and migrated in conversationFolders.ts.
  ipcMain.handle('conversations:foldersList', async () => {
    try {
      return await listFolders(conversationsDir())
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('conversations:folderCreate', async (_event, input: { name?: unknown; pinned?: unknown } | string) => {
    try {
      const name = typeof input === 'string' ? input : input?.name
      const pinned = typeof input === 'object' && input !== null ? input.pinned === true : false
      return await createFolder(conversationsDir(), name, { pinned })
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('conversations:folderRename', async (_event, id: string, name: unknown) => {
    try {
      return await renameFolder(conversationsDir(), id, name)
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('conversations:folderPin', async (_event, id: string, pinned: unknown) => {
    try {
      return await pinFolder(conversationsDir(), id, pinned)
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('conversations:folderDelete', async (_event, id: string, mode: 'keep-chats' | 'delete-chats' = 'keep-chats') => {
    try {
      const result = await deleteFolder(conversationsDir(), id, mode, await loadConfiguredApiKeys())
      if ('success' in result && result.mode === 'delete-chats') {
        for (const conversationId of result.conversationIds) {
          await fs.promises.rm(path.join(app.getPath('userData'), 'checkpoints', conversationId), { recursive: true, force: true })
        }
      }
      return result
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('conversations:move', async (_event, id: string, folderId: string | null) => {
    try {
      const result = await moveConversation(conversationsDir(), id, folderId, await loadConfiguredApiKeys())
      return 'success' in result ? { success: true } : result
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('conversations:pin', async (_event, id: string, pinned: boolean) => {
    try {
      const result = await pinConversation(conversationsDir(), id, pinned, { secrets: await loadConfiguredApiKeys() })
      return 'success' in result ? { success: true } : result
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('conversations:export', async (_event, id: string, format: 'json' | 'markdown' = 'json') => {
    try {
      const existing = await readConversation(conversationsDir(), id)
      if (!existing) throw new Error('Conversation not found')
      const safeFormat = format === 'markdown' ? 'markdown' : 'json'
      const extension = safeFormat === 'markdown' ? 'md' : 'json'
      const chosen = await dialog.showSaveDialog({
        title: `Export ${APP_NAME} chat`,
        defaultPath: `${existing.title.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 50) || 'vd-chat'}.${extension}`,
        filters: safeFormat === 'markdown'
          ? [{ name: 'Markdown', extensions: ['md'] }]
          : [{ name: 'JSON', extensions: ['json'] }],
      })
      if (chosen.canceled || !chosen.filePath) return { cancelled: true }
      const content = safeFormat === 'markdown'
        ? [
            `# ${redactSecrets(existing.title)}`,
            '',
            `Exported locally on ${new Date().toISOString()}.`,
            '',
            ...existing.messages.flatMap((message) => [
              `## ${message.role === 'user' ? 'User' : message.role === 'assistant' ? APP_NAME : 'System'}`,
              '',
              redactSecrets(message.content),
              '',
            ]),
          ].join('\n')
        : JSON.stringify(existing, null, 2)
      await fs.promises.writeFile(chosen.filePath, content, 'utf-8')
      return { success: true, path: chosen.filePath }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('conversations:import', async () => {
    try {
      const chosen = await dialog.showOpenDialog({
        title: `Import ${APP_NAME} chats`,
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (chosen.canceled) return []
      const imported = []
      const secrets = await loadConfiguredApiKeys()
      for (const file of chosen.filePaths) {
        const raw = JSON.parse(await fs.promises.readFile(file, 'utf-8'))
        const proposed = typeof raw?.id === 'string' && isValidSessionId(raw.id) ? raw.id : 'imported'
        const id = `${proposed}-import-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`.slice(0, 100)
        const normalized = normalizeConversation(raw, id, Date.now())
        if (!normalized) continue
        imported.push(await saveConversation(conversationsDir(), { ...normalized, id }, secrets))
      }
      return imported
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('conversations:list', async () => {
    try {
      return await listConversations(conversationsDir())
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('conversations:delete', async (_event, id: string) => {
    try {
      await deleteConversation(conversationsDir(), id)
      await fs.promises.rm(path.join(app.getPath('userData'), 'checkpoints', id), { recursive: true, force: true })
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })
}
