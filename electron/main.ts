/**
 * @author Virender Dhiman
 * @year 2025
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * PIT Agent — Electron Main Process (Slim Orchestrator)
 *
 * Creates the BrowserWindow and registers all IPC handler modules:
 * - handlers/fs.ts     — File system operations
 * - handlers/git.ts    — Git operations
 * - handlers/terminal.ts — Terminal PTY management
 * - handlers/tools.ts  — Agent tool execution
 * - handlers/settings.ts — Provider configs and encrypted API keys
 * - handlers/conversations.ts — Chat history in userData/conversations
 * - handlers/ai.ts     — AI chat with streaming, model discovery, cancel
 * - handlers/shell.ts  — OS shell operations
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { isExternalWebUrl, isSameAppPage } from './navigation'

// Handler module imports
import { registerFsHandlers } from './handlers/fs'
import { registerGitHandlers } from './handlers/git'
import { registerTerminalHandlers } from './handlers/terminal'
import { cancelActiveAgentCommands, registerToolHandlers } from './handlers/tools'
import { registerSettingsHandlers } from './handlers/settings'
import { registerConversationHandlers } from './handlers/conversations'
import { registerAiHandlers } from './handlers/ai'
import { registerShellHandlers } from './handlers/shell'
import { registerWorkspaceStateHandlers } from './handlers/workspaceState'
import { registerRepoMcpHandlers } from './handlers/repoMcp'
import { registerSharedStateHandlers, sanitizeSharedState } from './handlers/sharedState'
import { registerUpdateHandlers } from './handlers/updates'
import { registerDiagnosticsHandlers } from './handlers/diagnostics'
import { registerLspHandlers } from './handlers/lsp'
import { registerWorkspaceSearchHandlers } from './handlers/workspaceSearch'
import { registerSemanticIndexHandlers } from './handlers/semanticIndex'
import { registerMentionHandlers } from './handlers/mentions'
import { registerPrerequisiteHandlers } from './handlers/prerequisites'
import { registerConnectorHandlers } from './handlers/connectors'
import { registerScheduledTaskHandlers } from './handlers/scheduledTasks'
import { registerLocalModelHandlers } from './localModels'
import { closeBrowserSessions } from './browserTool'
import { appendDiagnosticsLog } from './diagnostics'
import { SingleIdeWindow } from './ideWindow'
import { SharedStateStore } from './sharedState'
import { LEGACY_USER_DATA_FOLDER, USER_DATA_FOLDER, migrateLegacyUserData, stableUserDataPath, userDataOverride } from './userDataPath'
import { APP_NAME } from '../shared/brand'
import { isSafeWorkspaceFile, nextQaDialogChoice, type UnsavedChoice } from './windowClose'
import type { DirtyFileSnapshot, SharedAppState } from '../src/types'
import { assertInWorkspace } from './lib/workspaceGuard'
import { remainingDirtyAfterPartialSave, saveDirtyFileSnapshots } from './lib/saveDirtyFiles'
import { registerAgentActivityBridge } from './agentActivityBridge'
import { loadRuntimeSettings } from './handlers/settings'
import { setActiveWorkspaceRegistry, WorkspaceRegistry } from './lib/workspaceRegistry'
import { WorkspaceStore } from './lib/workspaceStore'
import { registerWorkspaceHandlers } from './handlers/workspace'

// package.json has "type": "module", so the main bundle is ESM and has no CommonJS __dirname.
const __dirname = path.dirname(fileURLToPath(import.meta.url))
app.setName(APP_NAME)
const qaUserData = userDataOverride()
const appDataPath = app.getPath('appData')
const userDataMigration = qaUserData ? { status: 'skipped' as const, reason: 'same-path' as const } : migrateLegacyUserData(appDataPath)
app.setPath('userData', qaUserData || stableUserDataPath(appDataPath))
if (userDataMigration.status === 'migrated') {
  const message = `${APP_NAME}: migrated userData from "${LEGACY_USER_DATA_FOLDER}" to "${USER_DATA_FOLDER}" (legacy folder kept)`
  console.info(message)
  try {
    appendDiagnosticsLog(app.getPath('userData'), { source: 'main', severity: 'info', message })
  } catch {
    // Migration logging must never block startup.
  }
}
const APP_USER_MODEL_ID = 'com.vd.agent'
// Preserve the existing electron-builder appId so Windows groups the PIT icon
// correctly in the taskbar and Alt+Tab switcher.
if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID)

/** Main BrowserWindow reference — passed to handlers that need to send events to renderer */
let mainWindow: BrowserWindow | null = null
let rendererRecoveryAttempts = 0
const getMainWindow = () => mainWindow
const sharedState = new SharedStateStore()
const workspaceRegistry = new WorkspaceRegistry(path.join(app.getPath('userData'), 'recent-workspaces.json'))
setActiveWorkspaceRegistry(workspaceRegistry)
const workspaceStore = new WorkspaceStore(path.join(app.getPath('userData'), 'workspace.json'))
const getActiveWorkspacePath = () => workspaceStore.primaryPath()
const getActiveWorkspaceRoots = () => workspaceStore.rootModels()
const broadcastWorkspaceChanged = () => {
  const payload = {
    workspace: workspaceStore.get(),
    corrupt: workspaceStore.isCorrupt(),
    corruptMessage: workspaceStore.corruptReason(),
  }
  for (const window of getRendererWindows()) {
    try {
      if (!window.isDestroyed()) window.webContents.send('workspace:changed', payload)
    } catch { /* a closing window must not break the update */ }
  }
}
let ideCloseAllowed = false
let mainCloseAllowed = false
let qaDirtyStateLocked = false
const qaDialogQueue: UnsavedChoice[] = (process.env.VD_AGENT_QA_DIALOG_SEQUENCE || '')
  .split(',')
  .filter((choice): choice is UnsavedChoice => choice === 'save' || choice === 'dont-save' || choice === 'cancel')
const ideWindowManager = new SingleIdeWindow<BrowserWindow>(() => createIdeWindow())
const getIdeWindow = () => ideWindowManager.get()
const getRendererWindows = () => [mainWindow, getIdeWindow()].filter((window): window is BrowserWindow => !!window && !window.isDestroyed())

const originalConsoleError = console.error.bind(console)

function diagnosticMessage(args: unknown[]): string {
  return args.map((value) => {
    if (value instanceof Error) return value.stack || value.message
    if (typeof value === 'string') return value
    try { return JSON.stringify(value) } catch { return String(value) }
  }).join(' ')
}

function recordMainDiagnostic(args: unknown[]): void {
  try {
    appendDiagnosticsLog(app.getPath('userData'), { source: 'main', severity: 'error', message: diagnosticMessage(args) })
  } catch {
    // Diagnostics must never interfere with normal logging.
  }
}

console.error = (...args: unknown[]) => {
  recordMainDiagnostic(args)
  originalConsoleError(...args)
}

function recordUnhandledDiagnostic(message: string, stack?: string): void {
  try {
    appendDiagnosticsLog(app.getPath('userData'), { source: 'unhandled', severity: 'error', message, stack })
  } catch {
    // Diagnostics must never interfere with the original process failure.
  }
}

process.on('uncaughtException', (error) => {
  recordUnhandledDiagnostic(error?.message || String(error), error?.stack)
  originalConsoleError(`${APP_NAME} uncaught exception:`, error)
})
process.on('unhandledRejection', (reason) => {
  const error = reason instanceof Error ? reason : new Error(typeof reason === 'string' ? reason : JSON.stringify(reason))
  recordUnhandledDiagnostic(error.message, error.stack)
  originalConsoleError(`${APP_NAME} unhandled rejection:`, reason)
})

// ─── Window Management ────────────────────────────────────────────────────

function resolveWindowIcon(): string {
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png'
  const candidates = [
    path.join(process.resourcesPath, iconFile),
    path.join(__dirname, '../build', iconFile),
  ]
  const iconPath = candidates.find((candidate) => fs.existsSync(candidate))
  if (!iconPath) throw new Error(`Required PIT Agent window icon not found: ${candidates.join(', ')}`)
  return iconPath
}

function loadRenderer(window: BrowserWindow, role: 'main' | 'ide') {
  if (process.env.VITE_DEV_SERVER_URL) {
    const separator = process.env.VITE_DEV_SERVER_URL.includes('?') ? '&' : '?'
    void window.loadURL(`${process.env.VITE_DEV_SERVER_URL}${separator}window=${role}`)
  } else {
    void window.loadFile(path.join(__dirname, '../dist/index.html'), { query: { window: role } })
  }
}

function configureWindowLinks(window: BrowserWindow) {
  const contents = window.webContents
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalWebUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (isSameAppPage(url, contents.getURL())) return
    event.preventDefault()
    if (isExternalWebUrl(url)) void shell.openExternal(url)
  })
}

type IdeBounds = { x?: number; y?: number; width: number; height: number }

function ideBoundsPath(): string {
  return path.join(app.getPath('userData'), 'ide-window.json')
}

function readIdeBounds(): IdeBounds {
  try {
    const parsed = JSON.parse(fs.readFileSync(ideBoundsPath(), 'utf8')) as Partial<IdeBounds>
    return {
      ...(typeof parsed.x === 'number' ? { x: parsed.x } : {}),
      ...(typeof parsed.y === 'number' ? { y: parsed.y } : {}),
      width: typeof parsed.width === 'number' ? Math.max(900, Math.round(parsed.width)) : 1440,
      height: typeof parsed.height === 'number' ? Math.max(600, Math.round(parsed.height)) : 920,
    }
  } catch {
    return { width: 1440, height: 920 }
  }
}

function saveIdeBounds(window: BrowserWindow): void {
  try {
    if (!window.isDestroyed() && !window.isMaximized() && !window.isMinimized()) {
      fs.mkdirSync(path.dirname(ideBoundsPath()), { recursive: true })
      fs.writeFileSync(ideBoundsPath(), JSON.stringify(window.getBounds()), 'utf8')
    }
  } catch {
    // Window position is a convenience; failure must not affect the app.
  }
}

function dirtyFilesFromState(state: SharedAppState | null): DirtyFileSnapshot[] {
  if (!state) return []
  if (Array.isArray(state.dirtyFiles) && state.dirtyFiles.length > 0) return state.dirtyFiles
  if (state.fileDirty && state.selectedFile) return [{ path: state.selectedFile, content: state.fileContent }]
  return []
}

function broadcastSharedState(): void {
  for (const window of getRendererWindows()) {
    if (!window.isDestroyed()) window.webContents.send('shared-state:changed', sharedState.get())
  }
}

async function requestRendererDirtyFlush(window: BrowserWindow): Promise<void> {
  if (window.isDestroyed()) return
  const wc = window.webContents
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      ipcMain.removeListener('editor:flush-dirty-ack', onAck)
      resolve()
    }, 250)
    const onAck = (event: Electron.IpcMainEvent) => {
      if (event.sender !== wc) return
      clearTimeout(timer)
      ipcMain.removeListener('editor:flush-dirty-ack', onAck)
      resolve()
    }
    ipcMain.on('editor:flush-dirty-ack', onAck)
    wc.send('editor:flush-dirty')
  })
}

async function saveSharedDirtyFiles(): Promise<{ ok: true } | { ok: false; path: string; error: string }> {
  const state = sharedState.get()
  const dirty = dirtyFilesFromState(state)
  if (!state || dirty.length === 0 || !state.workspacePath) return { ok: false, path: '', error: 'Nothing to save.' }
  const activeRoots = workspaceStore.roots()
  const saved = await saveDirtyFileSnapshots(
    dirty,
    activeRoots.length ? activeRoots : state.workspacePath,
    assertInWorkspace,
    (target, content, encoding) => fs.promises.writeFile(target, content, encoding),
  )
  if (!saved.ok) {
    console.error('Failed to save unsaved file before window close:', saved.path, saved.error)
    const remaining = remainingDirtyAfterPartialSave(dirty, saved.saved)
    const savedSelected = state.selectedFile
      ? saved.saved.find((entry) => entry.path === state.selectedFile)?.content
      : undefined
    sharedState.set({
      ...state,
      fileContent: savedSelected ?? state.fileContent,
      fileDirty: remaining.length > 0,
      dirtyFiles: remaining,
    })
    broadcastSharedState()
    return { ok: false, path: saved.path, error: saved.error }
  }
  const selectedContent = state.selectedFile
    ? (dirty.find((entry) => entry.path === state.selectedFile)?.content ?? state.fileContent)
    : state.fileContent
  sharedState.set({
    ...state,
    fileContent: selectedContent,
    fileDirty: false,
    dirtyFiles: [],
  })
  broadcastSharedState()
  return { ok: true }
}

async function unsavedChoice(window: BrowserWindow, dirty: DirtyFileSnapshot[]): Promise<UnsavedChoice> {
  const qaChoice = nextQaDialogChoice(qaDialogQueue)
  if (qaChoice) return qaChoice
  const names = dirty.map((entry) => path.basename(entry.path)).join(', ')
  const result = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Unsaved changes',
    message: dirty.length === 1 ? 'This window has unsaved changes.' : `This window has ${dirty.length} unsaved files.`,
    detail: `${names}\n\nSave before closing, discard the changes, or keep the window open?`,
    buttons: ['Save', "Don't save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
  })
  return result.response === 0 ? 'save' : result.response === 1 ? 'dont-save' : 'cancel'
}

function closeWithUnsavedChoice(window: BrowserWindow, allowClose: () => void): void {
  void (async () => {
    await requestRendererDirtyFlush(window)
    const dirty = dirtyFilesFromState(sharedState.get())
    if (dirty.length === 0) {
      qaDirtyStateLocked = false
      allowClose()
      if (!window.isDestroyed()) window.close()
      return
    }
    const choice = await unsavedChoice(window, dirty)
    if (choice === 'cancel') return
    if (choice === 'save') {
      const saved = await saveSharedDirtyFiles()
      if (!saved.ok) {
        await dialog.showMessageBox(window, {
          type: 'error',
          title: 'Save failed',
          message: saved.path ? `Could not save ${path.basename(saved.path)}.` : 'Could not save unsaved files.',
          detail: saved.error || 'Close was cancelled.',
          buttons: ['OK'],
        })
        return
      }
    }
    qaDirtyStateLocked = false
    allowClose()
    if (!window.isDestroyed()) window.close()
  })().catch(() => {})
}

function createIdeWindow(): BrowserWindow {
  const icon = resolveWindowIcon()
  const ideWindow = new BrowserWindow({
    ...readIdeBounds(),
    minWidth: 1000,
    minHeight: 600,
    title: `${APP_NAME} — Code`,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0f172a',
    icon,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
      sandbox: true,
    },
  })

  loadRenderer(ideWindow, 'ide')
  configureWindowLinks(ideWindow)
  ideWindow.on('move', () => saveIdeBounds(ideWindow))
  ideWindow.on('resize', () => saveIdeBounds(ideWindow))
  ideWindow.on('close', (event) => {
    if (ideCloseAllowed) return
    event.preventDefault()
    closeWithUnsavedChoice(ideWindow, () => { ideCloseAllowed = true })
  })
  ideWindow.on('closed', () => {
    saveIdeBounds(ideWindow)
    ideCloseAllowed = false
    ideWindowManager.setClosed(ideWindow)
  })
  return ideWindow
}

function createWindow() {
  const icon = resolveWindowIcon()
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1000,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0f172a',
    icon,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
      sandbox: true,
    },
  })

  loadRenderer(mainWindow, 'main')
  configureWindowLinks(mainWindow)
  if (process.env.VITE_DEV_SERVER_URL) mainWindow.webContents.openDevTools()
  mainWindow.webContents.on('render-process-gone', async (_event, details) => {
    if (details.reason === 'clean-exit' || !mainWindow || mainWindow.isDestroyed()) return
    rendererRecoveryAttempts++
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: `${APP_NAME} recovered from a crash`,
      message: 'The interface process stopped unexpectedly. Your saved chats and pre-edit checkpoints are still on disk.',
      detail: `Reason: ${details.reason}. Exit code: ${details.exitCode}.`,
      buttons: rendererRecoveryAttempts <= 2 ? ['Close', `Reload ${APP_NAME}`] : ['Close'],
      defaultId: rendererRecoveryAttempts <= 2 ? 1 : 0,
      cancelId: 0,
    })
    if (choice.response === 1 && mainWindow && !mainWindow.isDestroyed()) mainWindow.reload()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
    mainCloseAllowed = false
    closeBrowserSessions()
  })
  mainWindow.on('close', (event) => {
    if (mainCloseAllowed) return
    event.preventDefault()
    closeWithUnsavedChoice(mainWindow!, () => { mainCloseAllowed = true })
  })
}

// ─── App Lifecycle ────────────────────────────────────────────────────────

app.whenReady().then(async () => {
  if (process.platform === 'darwin' && app.dock) {
    try { app.dock.setIcon(resolveWindowIcon()) } catch { /* packaged resources may be unavailable during early startup */ }
  }
  // Set Content Security Policy headers
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          process.env.VITE_DEV_SERVER_URL
            ? "default-src 'self' 'unsafe-inline' 'unsafe-eval' http://localhost:* https:; script-src 'self' 'unsafe-inline' 'unsafe-eval' http://localhost:*; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https: http:; connect-src 'self' http://localhost:* https: ws://localhost:*"
            : "default-src 'self' 'unsafe-inline' https:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https: http:; connect-src 'self' https: ws:"
        ],
      },
    })
  })
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)

  await workspaceRegistry.load()
  let legacyWorkspacePath = ''
  try {
    const settings = await loadRuntimeSettings()
    if (typeof settings?.workspacePath === 'string' && settings.workspacePath.trim()) {
      legacyWorkspacePath = settings.workspacePath
      await workspaceRegistry.remember(settings.workspacePath, false)
    }
  } catch { /* settings may be unavailable on first launch */ }
  // A legacy single-path workspace loads as a one-root workspace (#92).
  await workspaceStore.load(legacyWorkspacePath)
  for (const root of workspaceStore.rootModels()) await workspaceRegistry.remember(root.path, false)

  createWindow()

  ipcMain.handle('window:role', (event) => BrowserWindow.fromWebContents(event.sender) === getIdeWindow() ? 'ide' : 'main')
  ipcMain.handle('window:openIde', () => {
    const result = ideWindowManager.openOrFocus()
    return { opened: true, created: result.created }
  })
  ipcMain.handle('window:focusMain', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show()
      mainWindow.focus()
      return { success: true }
    }
    return { success: false, error: 'Main Agent window is not available.' }
  })
  ipcMain.handle('qa:set-dialog-sequence', (_event, choices: unknown) => {
    if (!Array.isArray(choices)) return { success: false }
    qaDialogQueue.splice(0, qaDialogQueue.length, ...choices.filter((choice): choice is UnsavedChoice => choice === 'save' || choice === 'dont-save' || choice === 'cancel'))
    return { success: true }
  })
  ipcMain.handle('qa:set-dirty-state', (_event, filePath: unknown, content: unknown) => {
    const current = sharedState.get()
    if (!current || typeof filePath !== 'string' || typeof content !== 'string' || !isSafeWorkspaceFile(current.workspacePath, filePath)) return { success: false }
    const dirtyFiles = [{ path: filePath, content }]
    const next = sanitizeSharedState({
      ...current,
      selectedFile: filePath,
      openFiles: [...new Set([...current.openFiles, filePath])],
      fileContent: content,
      fileDirty: true,
      dirtyFiles,
    })
    qaDirtyStateLocked = true
    sharedState.set(next)
    for (const window of getRendererWindows()) window.webContents.send('shared-state:changed', next)
    return { success: true }
  })
  ipcMain.handle('qa:close-window', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || window.isDestroyed()) return { success: false }
    window.close()
    return { success: true }
  })
  let semanticIndexApi: ReturnType<typeof registerSemanticIndexHandlers> | null = null
  registerSharedStateHandlers({
    sharedState,
    getMainWindow,
    getIdeWindow,
    getRendererWindows,
    isWorkspaceTrusted: (workspace) => workspaceRegistry.isTrusted(workspace),
    rememberWorkspace: (workspace) => workspaceRegistry.remember(workspace),
    isDirtyStateLocked: () => qaDirtyStateLocked,
    onWorkspaceApplied: (state) => {
      void workspaceStore.syncPrimaryFromShared(state.workspacePath)
        .then((changed) => { if (changed) broadcastWorkspaceChanged() })
        .catch(() => {})
      void semanticIndexApi?.applySettings()
    },
  })
  registerWorkspaceHandlers({
    getMainWindow,
    store: workspaceStore,
    rememberRoot: (rootPath) => workspaceRegistry.remember(rootPath),
    broadcast: broadcastWorkspaceChanged,
  })

  // Register all IPC handler modules. The active workspace and its roots come from
  // the main-process workspace store (#92), never from renderer arguments.
  registerFsHandlers(
    getMainWindow,
    getActiveWorkspacePath,
    async (workspacePath) => {
      await workspaceRegistry.remember(workspacePath)
      await workspaceStore.openSingle(workspacePath)
      broadcastWorkspaceChanged()
    },
    getActiveWorkspaceRoots,
  )
  registerGitHandlers(getActiveWorkspaceRoots)
  registerTerminalHandlers(getRendererWindows)
  registerToolHandlers(getActiveWorkspacePath, getActiveWorkspaceRoots)
  registerRepoMcpHandlers(getActiveWorkspacePath)
  registerAgentActivityBridge(getRendererWindows, cancelActiveAgentCommands, async () => {
    const settings = await loadRuntimeSettings()
    const providerKeys = (settings.providers || []).map((provider: { apiKey?: unknown }) => provider.apiKey)
    const environmentValues = Object.values(process.env)
    return [...providerKeys, ...environmentValues].filter((value): value is string => typeof value === 'string' && value.length >= 8)
  })
  semanticIndexApi = registerSemanticIndexHandlers(getActiveWorkspacePath, getRendererWindows, getActiveWorkspaceRoots)
  registerMentionHandlers(getActiveWorkspacePath, getActiveWorkspaceRoots)
  registerSettingsHandlers({
    onSaved: (saved) => {
      void semanticIndexApi?.applySettings()
      // Keep the main-process active workspace aligned when settings change the workspace path.
      if (typeof saved?.workspacePath === 'string' && saved.workspacePath.trim()) {
        void workspaceStore.syncPrimaryFromShared(saved.workspacePath)
          .then((changed) => { if (changed) broadcastWorkspaceChanged() })
          .catch(() => {})
      }
    },
  })
  registerConversationHandlers()
  registerWorkspaceStateHandlers(getActiveWorkspacePath, getActiveWorkspaceRoots)
  registerUpdateHandlers(getRendererWindows)
  registerDiagnosticsHandlers()
  registerLspHandlers(getActiveWorkspacePath)
  registerWorkspaceSearchHandlers(getActiveWorkspacePath, getActiveWorkspaceRoots)
  registerAiHandlers(getRendererWindows)
  registerShellHandlers()
  registerPrerequisiteHandlers(getMainWindow)
  registerConnectorHandlers()
  registerScheduledTaskHandlers(getRendererWindows)
  registerLocalModelHandlers()
  // The renderer owns the single accessible menu bar; avoid a duplicate native menu.
  Menu.setApplicationMenu(null)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', closeBrowserSessions)
