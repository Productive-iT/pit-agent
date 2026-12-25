/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * IPC handlers for shared window state. The publish path gates workspace switches
 * behind the trust prompt and queues one publish while a prompt is pending.
 */
import { BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import type { SharedAppState } from '../../src/types'
import { shouldAcceptSharedStateUpdate } from '../../src/lib/sharedStateSync'
import type { SharedStateStore } from '../sharedState'
import {
  beginTrustPrompt,
  isSenderDestroyed,
  isStaleAfterTrustPrompt,
  needsWorkspaceTrustPrompt,
  onPublishDuringTrustPrompt,
  sendToSender,
  settleTrustPrompt,
  shouldReplayQueuedPublish,
  type TrustPromptGate,
  WORKSPACE_TRUST_CANCEL_MESSAGE,
} from '../lib/workspaceTrust'

export type SharedStateHandlerDeps = {
  sharedState: SharedStateStore
  getMainWindow: () => BrowserWindow | null
  getIdeWindow: () => BrowserWindow | null
  getRendererWindows: () => BrowserWindow[]
  isWorkspaceTrusted: (workspace: string) => boolean
  rememberWorkspace: (workspace: string) => Promise<void> | void
  isDirtyStateLocked?: () => boolean
  onWorkspaceApplied?: (state: SharedAppState) => void
}

type QueuedSharedPublish = {
  sender: WebContents
  next: SharedAppState
  senderRole: 'main' | 'ide'
  workspaceAtQueue: string
}

export function sanitizeSharedState(next: SharedAppState): SharedAppState {
  const dirtyFiles = Array.isArray(next.dirtyFiles) ? next.dirtyFiles : []
  return {
    ...next,
    dirtyFiles,
    fileDirty: dirtyFiles.length > 0 || next.fileDirty === true,
    settings: {
      ...next.settings,
      providers: next.settings.providers.map((provider) => ({ ...provider, apiKey: '' })),
    },
  }
}

export function registerSharedStateHandlers(deps: SharedStateHandlerDeps) {
  const { sharedState } = deps
  const isDirtyStateLocked = deps.isDirtyStateLocked || (() => false)
  const isTrusted = (workspace: string) => deps.isWorkspaceTrusted(workspace)
  let trustPromptGate: TrustPromptGate = { pendingPath: null, queuedPath: null }
  let queuedSharedPublish: QueuedSharedPublish | null = null

  const windowForSender = (sender: WebContents): BrowserWindow | null => {
    try {
      return BrowserWindow.fromWebContents(sender)
    } catch {
      return null
    }
  }

  const broadcast = (safeState: SharedAppState, skipSender?: WebContents) => {
    for (const window of deps.getRendererWindows()) {
      try {
        if (window.isDestroyed()) continue
        if (skipSender && window.webContents === skipSender) continue
        window.webContents.send('shared-state:changed', safeState)
      } catch {
        // A closing window must not break the update.
      }
    }
  }

  const applyPublish = async (
    publishSender: WebContents,
    publishNext: SharedAppState,
    publishRole: 'main' | 'ide',
  ) => {
    const current = sharedState.get()
    const currentWorkspace = current?.workspacePath || ''
    let candidate = publishNext

    if (needsWorkspaceTrustPrompt(currentWorkspace, candidate.workspacePath, isTrusted)) {
      const workspaceAtStart = currentWorkspace
      trustPromptGate = beginTrustPrompt(candidate.workspacePath)
      try {
        const host = deps.getMainWindow() || windowForSender(publishSender)
        if (!host || host.isDestroyed()) {
          sendToSender(publishSender, 'workspace:trust-rejected', { path: candidate.workspacePath, message: WORKSPACE_TRUST_CANCEL_MESSAGE })
          return
        }
        const picked = await dialog.showOpenDialog(host, {
          title: 'Confirm workspace folder',
          defaultPath: candidate.workspacePath,
          properties: ['openDirectory'],
        })
        if (picked.canceled || !picked.filePaths[0]) {
          sendToSender(publishSender, 'workspace:trust-rejected', { path: candidate.workspacePath, message: WORKSPACE_TRUST_CANCEL_MESSAGE })
          return
        }
        await deps.rememberWorkspace(picked.filePaths[0])
        candidate = { ...candidate, workspacePath: picked.filePaths[0] }

        const workspaceNow = sharedState.get()?.workspacePath || ''
        if (isStaleAfterTrustPrompt(workspaceAtStart, workspaceNow)) return
        if (!shouldAcceptSharedStateUpdate(publishRole, workspaceNow, candidate.workspacePath, isTrusted)) return
        const safeState = sanitizeSharedState(candidate)
        sharedState.set(safeState)
        broadcast(safeState, publishSender)
        try { deps.onWorkspaceApplied?.(safeState) } catch { /* workspace hooks must not break publishing */ }
      } finally {
        const settled = settleTrustPrompt(trustPromptGate)
        trustPromptGate = settled.gate
      }
      return
    }

    if (!shouldAcceptSharedStateUpdate(publishRole, currentWorkspace, candidate.workspacePath, isTrusted)) return
    const safeState = sanitizeSharedState(candidate)
    sharedState.set(safeState)
    broadcast(safeState, publishSender)
    try { deps.onWorkspaceApplied?.(safeState) } catch { /* workspace hooks must not break publishing */ }
  }

  const handlePublish = async (sender: WebContents, next: SharedAppState) => {
    if (!next || next.version !== 1 || typeof next.workspacePath !== 'string') return
    // A publish from an already closed window must not prompt, queue, or send.
    if (isSenderDestroyed(sender)) return
    if (isDirtyStateLocked() && !next.fileDirty) return
    const senderWindow = windowForSender(sender)
    const senderRole = senderWindow && senderWindow === deps.getIdeWindow() ? 'ide' : 'main'

    const arrival = onPublishDuringTrustPrompt(trustPromptGate, next.workspacePath)
    if (arrival.disposition === 'drop') return
    if (arrival.disposition === 'queue') {
      trustPromptGate = arrival.gate
      queuedSharedPublish = {
        sender,
        next,
        senderRole,
        workspaceAtQueue: sharedState.get()?.workspacePath || '',
      }
      return
    }

    await applyPublish(sender, next, senderRole)

    const queued = queuedSharedPublish
    queuedSharedPublish = null
    if (!queued) return
    // Skip replay when the window that queued it closed while the prompt was open.
    if (isSenderDestroyed(queued.sender)) return
    const workspaceNow = sharedState.get()?.workspacePath || ''
    if (!shouldReplayQueuedPublish(queued.workspaceAtQueue, workspaceNow, queued.next.workspacePath)) return
    await applyPublish(queued.sender, queued.next, queued.senderRole)
  }

  ipcMain.handle('shared-state:get', () => sharedState.get())
  ipcMain.on('shared-state:publish', (event, next: SharedAppState) => {
    return handlePublish(event.sender, next).catch((error: unknown) => {
      if (isSenderDestroyed(event.sender)) return
      console.error('shared-state publish failed:', error instanceof Error ? error.message : String(error))
    })
  })
}
