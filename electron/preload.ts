/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * PIT Agent — Preload Script
 *
 * Exposes a safe, typed API bridge between the renderer (React app)
 * and the main process (Node.js). Uses contextBridge for security.
 *
 * All methods are invoked via invokeWithTimeout() and return promises.
 * Event listeners (onAIStream, onTerminalData) use ipcRenderer.on().
 */
import { contextBridge, ipcRenderer } from 'electron'
import type { SetupDefinition, SetupItemId } from '../src/lib/prerequisiteSetup'
import type { DiagnosticsViewerPayload } from './diagnostics'
import type { RepoIndexStatus, RepoMcpConfigStatus, SharedAppState, WorkspaceRules } from '../src/types'
import type { AgentActivityEvent } from '../src/lib/agentActivity'
import type { SemanticIndexStatus } from '../src/lib/semanticIndexSettings'
import type { SemanticIndexHit } from './semanticIndex'
import type { ContextMentionRequest, ResolveContextMentionsResponse, SymbolMentionCandidate } from '../src/lib/contextMentions'
import type { CompareStartRequest, CompareStartResult, CompareStreamEvent } from '../src/lib/modelCompare'
import type { MoveProgress } from '../src/lib/moveProgress'

/** Invoke with a timeout — prevents renderer from hanging if main process stalls */
function invokeWithTimeout(channel: string, ...args: any[]): Promise<any> {
  // tool:execute outlives run_command's own 30 s limit so its clearer timeout message wins.
  const configuredAiTimeout = Number(process.env.VD_AGENT_CHAT_TIMEOUT_MS)
  const aiTimeout = Number.isFinite(configuredAiTimeout) && configuredAiTimeout > 0 ? configuredAiTimeout : 10 * 60 * 1000
  const ms = channel === 'ollama:pullSmallModel' ? 15 * 60_000 : channel === 'ai:chat' ? aiTimeout : channel === 'tool:execute' ? 60_000 : 30_000
  return Promise.race([
    ipcRenderer.invoke(channel, ...args),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`IPC timeout: ${channel} did not respond in ${ms / 1000}s`)), ms)),
  ])
}

function invokeWithoutTimeout(channel: string, ...args: any[]): Promise<any> {
  return ipcRenderer.invoke(channel, ...args)
}

export const __testInvokeWithTimeout = invokeWithTimeout
export const __testInvokeWithoutTimeout = invokeWithoutTimeout

contextBridge.exposeInMainWorld('api', {
  platform: process.platform,
  // ═══ App windows and shared state ════════════════════════════════════════════
  windowRole: new URLSearchParams(location.search).get('window') === 'ide' ? 'ide' as const : 'main' as const,
  openIdeWindow: () => invokeWithTimeout('window:openIde') as Promise<{ opened: boolean; created: boolean }>,
  focusMainWindow: () => invokeWithTimeout('window:focusMain') as Promise<{ success: boolean; error?: string }>,
  getSharedState: () => invokeWithTimeout('shared-state:get') as Promise<SharedAppState | null>,
  publishSharedState: (state: SharedAppState) => { ipcRenderer.send('shared-state:publish', state) },
  onSharedState: (cb: (state: SharedAppState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: SharedAppState) => cb(state)
    ipcRenderer.on('shared-state:changed', listener)
    return () => { ipcRenderer.removeListener('shared-state:changed', listener) }
  },
  onEditorFlushDirty: (cb: () => void) => {
    const listener = () => cb()
    ipcRenderer.on('editor:flush-dirty', listener)
    return () => { ipcRenderer.removeListener('editor:flush-dirty', listener) }
  },
  ackEditorFlushDirty: () => { ipcRenderer.send('editor:flush-dirty-ack') },
  onWorkspaceTrustRejected: (cb: (payload: { path?: string; message: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { path?: string; message: string }) => cb(payload)
    ipcRenderer.on('workspace:trust-rejected', listener)
    return () => { ipcRenderer.removeListener('workspace:trust-rejected', listener) }
  },
  ...(process.env.VD_AGENT_QA_DIALOGS === '1' ? {
    qaSetDialogSequence: (choices: string[]) => invokeWithTimeout('qa:set-dialog-sequence', choices),
    qaSetDirtyState: (filePath: string, content: string) => invokeWithTimeout('qa:set-dirty-state', filePath, content),
    qaCloseWindow: () => invokeWithTimeout('qa:close-window'),
  } : {}),

  // ═══ File System ══════════════════════════════════════════════════════════════
  // Browse, read, write, create, delete files and directories
  // File System
  openDirectory: () => invokeWithTimeout('fs:openDirectory'),
  workspaceGet: () => invokeWithTimeout('workspace:get'),
  workspaceAddRoot: () => invokeWithTimeout('workspace:addRoot'),
  workspaceRemoveRoot: (rootId: string) => invokeWithTimeout('workspace:removeRoot', rootId),
  workspaceRecoverCorrupt: () => invokeWithTimeout('workspace:recoverCorrupt'),
  onWorkspaceChanged: (cb: (payload: { workspace: import('../src/lib/workspaceRoots').WorkspaceInfo | null; corrupt: boolean; corruptMessage?: string }) => void) => {
    const listener = (_event: unknown, payload: { workspace: import('../src/lib/workspaceRoots').WorkspaceInfo | null; corrupt: boolean; corruptMessage?: string }) => cb(payload)
    ipcRenderer.on('workspace:changed', listener)
    return () => { ipcRenderer.removeListener('workspace:changed', listener) }
  },
  pickContext: (workspacePath: string) => invokeWithTimeout('fs:pickContext', workspacePath),
  readDirectory: (dirPath: string) => invokeWithTimeout('fs:readDirectory', dirPath),
  readFile: (filePath: string) => invokeWithTimeout('fs:readFile', filePath),
  writeFile: (filePath: string, content: string) => invokeWithTimeout('fs:writeFile', filePath, content),
  getParentPath: (dirPath: string) => invokeWithTimeout('fs:getParentPath', dirPath),
  createFile: (filePath: string) => invokeWithTimeout('fs:createFile', filePath),
  createDirectory: (dirPath: string) => invokeWithTimeout('fs:createDirectory', dirPath),
  deleteFile: (filePath: string) => invokeWithTimeout('fs:deleteFile', filePath),
  rename: (oldPath: string, newPath: string, operationId?: string) => invokeWithoutTimeout('fs:rename', oldPath, newPath, operationId),
  cancelRename: (operationId: string) => invokeWithTimeout('fs:cancelRename', operationId),
  onRenameProgress: (cb: (progress: MoveProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: MoveProgress) => cb(progress)
    ipcRenderer.on('fs:renameProgress', listener)
    return () => { ipcRenderer.removeListener('fs:renameProgress', listener) }
  },
  walkDirectory: (dirPath: string) => invokeWithTimeout('fs:walkDirectory', dirPath),
  workspaceSearch: (options: Record<string, unknown>) => invokeWithTimeout('search:workspace', options),
  workspaceSearchCancel: (searchId: string) => invokeWithTimeout('search:cancel', searchId),

  // ═══ Git ══════════════════════════════════════════════════════════════════════
  // Full git operations: status, diff, commit, push, pull, branches, stash
  gitStatus: (repoPath: string) => invokeWithTimeout('git:status', repoPath),
  gitDiff: (repoPath: string, filePath?: string) => invokeWithTimeout('git:diff', repoPath, filePath),
  gitDiffStaged: (repoPath: string) => invokeWithTimeout('git:diffStaged', repoPath),
  gitApplyPatch: (repoPath: string, patch: string, opts?: { reverse?: boolean; cached?: boolean }) => invokeWithTimeout('git:applyPatch', repoPath, patch, opts),
  gitCommit: (repoPath: string, message: string) => invokeWithTimeout('git:commit', repoPath, message),
  gitCommitStaged: (repoPath: string, message: string) => invokeWithTimeout('git:commitStaged', repoPath, message),
  gitPush: (repoPath: string, branch?: string) => invokeWithTimeout('git:push', repoPath, branch),
  gitPull: (repoPath: string) => invokeWithTimeout('git:pull', repoPath),
  gitInit: (repoPath: string) => invokeWithTimeout('git:init', repoPath),
  gitLog: (repoPath: string, count?: number) => invokeWithTimeout('git:log', repoPath, count),
  gitFileLog: (repoPath: string, filePath: string, count?: number) => invokeWithTimeout('git:fileLog', repoPath, filePath, count),
  gitIsRepo: (dirPath: string) => invokeWithTimeout('git:isRepo', dirPath),
  gitBranches: (repoPath: string) => invokeWithTimeout('git:branches', repoPath),
  gitCreateBranch: (repoPath: string, branchName: string) => invokeWithTimeout('git:createBranch', repoPath, branchName),
  gitSwitchBranch: (repoPath: string, branchName: string) => invokeWithTimeout('git:switchBranch', repoPath, branchName),
  gitDeleteBranch: (repoPath: string, branchName: string) => invokeWithTimeout('git:deleteBranch', repoPath, branchName),
  gitStash: (repoPath: string) => invokeWithTimeout('git:stash', repoPath),
  gitStashPop: (repoPath: string) => invokeWithTimeout('git:stashPop', repoPath),
  gitStage: (repoPath: string, files: string[]) => invokeWithTimeout('git:stage', repoPath, files),
  gitUnstage: (repoPath: string, files: string[]) => invokeWithTimeout('git:unstage', repoPath, files),
  gitWorktrees: (repoPath: string) => invokeWithTimeout('git:worktrees', repoPath),
  gitCreateWorktree: (repoPath: string, branch: string, startPoint?: string) => invokeWithTimeout('git:createWorktree', repoPath, branch, startPoint),
  gitRemoveWorktree: (repoPath: string, worktreePath: string) => invokeWithTimeout('git:removeWorktree', repoPath, worktreePath),
  gitCreateDraftPr: (request: { repoPath: string; branch: string; base: string; title: string; body: string }) => invokeWithTimeout('git:createDraftPr', request),

  // ═══ Terminal ══════════════════════════════════════════════════════════════════
  // Real shell terminals via node-pty (PowerShell/bash)
  terminalCreate: (termId: string, cwd: string) => invokeWithTimeout('terminal:create', termId, cwd),
  terminalWrite: (termId: string, data: string) => invokeWithTimeout('terminal:write', termId, data),
  terminalResize: (termId: string, cols: number, rows: number) => invokeWithTimeout('terminal:resize', termId, cols, rows),
  terminalKill: (termId: string) => invokeWithTimeout('terminal:kill', termId),
  onTerminalData: (cb: (termId: string, data: string) => void) => {
    ipcRenderer.on('terminal:data', (_e, termId, data) => cb(termId, data))
  },
  onTerminalExit: (cb: (termId: string, exitCode: number) => void) => {
    ipcRenderer.on('terminal:exit', (_e, termId, exitCode) => cb(termId, exitCode))
  },

  // ═══ Agent Tools ══════════════════════════════════════════════════════════════
  // Tools the agent calls autonomously (definitions in src/types AGENT_TOOLS)
  toolExecute: (tool: { name: string; args: Record<string, any>; workspace?: string; sessionId?: string; taskId?: string; activityRunId?: string; workingMode?: 'plan' | 'build' | 'multitask' | 'ask' | 'review' | 'debug' }) => invokeWithTimeout('tool:execute', tool),
  publishAgentActivity: (event: AgentActivityEvent) => { ipcRenderer.send('agent:activity:publish', event) },
  onAgentActivity: (cb: (event: AgentActivityEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: AgentActivityEvent) => cb(payload)
    ipcRenderer.on('agent:activity', listener)
    return () => { ipcRenderer.removeListener('agent:activity', listener) }
  },
  cancelAgentActivity: (runId?: string) => { ipcRenderer.send('agent:activity:cancel', runId) },
  onRepoIndexStatus: (cb: (status: RepoIndexStatus) => void) => {
    const listener = (_e: unknown, status: RepoIndexStatus) => cb(status)
    ipcRenderer.on('repo-index:status', listener)
    return () => { ipcRenderer.removeListener('repo-index:status', listener) }
  },
  semanticIndexStatus: () => invokeWithTimeout('semanticIndex:status'),
  semanticIndexRebuild: () => invokeWithoutTimeout('semanticIndex:rebuild'),
  semanticIndexClear: () => invokeWithTimeout('semanticIndex:clear'),
  semanticIndexQuery: (text: string, k?: number) => invokeWithoutTimeout('semanticIndex:query', text, k),
  onSemanticIndexStatus: (cb: (status: SemanticIndexStatus) => void) => {
    const listener = (_e: unknown, status: SemanticIndexStatus) => cb(status)
    ipcRenderer.on('semantic-index:status', listener)
    return () => { ipcRenderer.removeListener('semantic-index:status', listener) }
  },
  resolveContextMentions: (payload: { mentions: ContextMentionRequest[]; query?: string }) => invokeWithTimeout('contextMentions:resolve', payload),
  contextMentionSymbols: () => invokeWithTimeout('contextMentions:symbols'),
  vscodeStatus: (workspace: string) => invokeWithTimeout('vscode:status', workspace),
  vscodeInstallBridge: () => invokeWithTimeout('vscode:installBridge'),
  vscodeOpenWorkspace: (workspace: string) => invokeWithTimeout('vscode:openWorkspace', workspace),
  onCheckpointCreated: (cb: (checkpoint: CheckpointSummary) => void) => {
    const listener = (_e: unknown, checkpoint: CheckpointSummary) => cb(checkpoint)
    ipcRenderer.on('checkpoint:created', listener)
    return () => { ipcRenderer.removeListener('checkpoint:created', listener) }
  },
  onCheckpointUpdated: (cb: (checkpoint: CheckpointSummary) => void) => {
    const listener = (_e: unknown, checkpoint: CheckpointSummary) => cb(checkpoint)
    ipcRenderer.on('checkpoint:updated', listener)
    return () => { ipcRenderer.removeListener('checkpoint:updated', listener) }
  },

  // ═══ Settings ══════════════════════════════════════════════════════════════════
  // API keys, providers, workspace config
  loadSettings: () => invokeWithTimeout('settings:load'),
  saveSettings: (settings: any) => invokeWithTimeout('settings:save', settings),
  ollamaModels: () => invokeWithTimeout('ollama:models'),
  ollamaPullSmallModel: (request: { consent: boolean; model: string }) => invokeWithTimeout('ollama:pullSmallModel', request),
  localModelsStatus: () => invokeWithTimeout('localModels:status'),
  localModelsSaveSettings: (patch: any) => invokeWithTimeout('localModels:saveSettings', patch),
  localModelsSetHfToken: (token: string) => invokeWithTimeout('localModels:setHfToken', token),
  localModelsClearHfToken: () => invokeWithTimeout('localModels:clearHfToken'),
  localModelsPickFile: () => invokeWithTimeout('localModels:pickFile'),
  localModelsAddFile: (filePath: string, mode: 'copy' | 'reference') => invokeWithTimeout('localModels:addFile', filePath, mode),
  localModelsListHf: (repoOrUrl: string) => invokeWithTimeout('localModels:hfList', repoOrUrl),
  localModelsDownload: (request: any) => invokeWithoutTimeout('localModels:download', request),
  localModelsCancel: (id: string) => invokeWithTimeout('localModels:cancel', id),
  localModelsCancelDownload: (id: string) => invokeWithTimeout('localModels:cancel', id),
  localModelsDownloadStatus: (id: string) => invokeWithTimeout('localModels:status', id),
  onLocalModelsProgress: (cb: (progress: { id: string; bytes: number; total: number }) => void) => { const listener = (_event: Electron.IpcRendererEvent, progress: { id: string; bytes: number; total: number }) => cb(progress); ipcRenderer.on('localModels:progress', listener); return () => ipcRenderer.removeListener('localModels:progress', listener) },
  onLocalModelsDone: (cb: (payload: { id: string; model: any }) => void) => { const listener = (_event: Electron.IpcRendererEvent, payload: { id: string; model: any }) => cb(payload); ipcRenderer.on('localModels:done', listener); return () => ipcRenderer.removeListener('localModels:done', listener) },
  onLocalModelsError: (cb: (payload: { id: string; error: string }) => void) => { const listener = (_event: Electron.IpcRendererEvent, payload: { id: string; error: string }) => cb(payload); ipcRenderer.on('localModels:error', listener); return () => ipcRenderer.removeListener('localModels:error', listener) },
  localModelsLoad: (id: string, override?: boolean) => invokeWithoutTimeout('localModels:load', id, override),
  localModelsUnload: () => invokeWithTimeout('localModels:unload'),
  localModelsDelete: (id: string) => invokeWithTimeout('localModels:delete', id),
  localModelsChat: (prompt: string) => invokeWithTimeout('localModels:chat', prompt),
  memoryExport: (scope?: 'global' | 'workspace', workspace?: string) => invokeWithTimeout('memory:export', scope, workspace),
  memorySemanticStatus: () => invokeWithTimeout('memory:semanticStatus'),
  connectorCatalog: () => invokeWithTimeout('connectors:catalog'),
  connectorState: () => invokeWithTimeout('connectors:state'),
  connectorConnect: (id: string, endpoint?: string) => invokeWithTimeout('connectors:connect', id, endpoint),
  connectorCancel: (id: string) => invokeWithTimeout('connectors:cancel', id),
  connectorDisconnect: (id: string) => invokeWithTimeout('connectors:disconnect', id),
  connectorTest: (id: string) => invokeWithTimeout('connectors:test', id),
  connectorLogs: (id: string) => invokeWithTimeout('connectors:logs', id),
  scheduledTasksList: () => invokeWithTimeout('scheduledTasks:list'),
  scheduledTaskSave: (task: any) => invokeWithTimeout('scheduledTasks:save', task),
  scheduledTaskDelete: (id: string) => invokeWithTimeout('scheduledTasks:delete', id),
  scheduledTaskPause: (id: string, enabled: boolean) => invokeWithTimeout('scheduledTasks:pause', id, enabled),
  scheduledTasksConfig: (config: { enabled?: boolean; maxRunsPerHour?: number }) => invokeWithTimeout('scheduledTasks:config', config),
  scheduledTaskRunNow: (id: string) => invokeWithTimeout('scheduledTasks:runNow', id),
  scheduledTaskDecision: (taskId: string, runId: string, approved: boolean) => invokeWithTimeout('scheduledTasks:decision', taskId, runId, approved),
  scheduledTaskComplete: (taskId: string, runId: string, status: 'completed' | 'failed', detail: string) => invokeWithTimeout('scheduledTasks:complete', taskId, runId, status, detail),
  computerUseStop: () => invokeWithTimeout('computerUse:stop'),
  computerUseEnable: () => invokeWithTimeout('computerUse:enable'),
  computerUseState: () => invokeWithTimeout('computerUse:state'),
  terminalSandboxPrepareImage: () => invokeWithTimeout('terminalSandbox:prepareImage'),
  onScheduledTaskApproval: (cb: (payload: { taskId: string; runId: string; taskName?: string; prompt: string }) => void) => { const listener = (_e: Electron.IpcRendererEvent, payload: { taskId: string; runId: string; taskName?: string; prompt: string }) => cb(payload); ipcRenderer.on('scheduled-task:approval-needed', listener); return () => ipcRenderer.removeListener('scheduled-task:approval-needed', listener) },
  onScheduledTaskExecute: (cb: (payload: { taskId: string; runId: string; taskName?: string; prompt: string }) => void) => { const listener = (_e: Electron.IpcRendererEvent, payload: { taskId: string; runId: string; taskName?: string; prompt: string }) => cb(payload); ipcRenderer.on('scheduled-task:execute', listener); return () => ipcRenderer.removeListener('scheduled-task:execute', listener) },

  // ═══ AI ════════════════════════════════════════════════════════════════════════
  // Streaming chat completions, per-key model discovery, cancellation
  aiChat: (config: { provider: string; apiKey: string; baseUrl: string; model: string; messages: any[]; stream?: boolean; autoSelect?: boolean; knownModels?: string[]; modelPerformance?: Record<string, unknown>; taskKind?: string; modelBudget?: 'cheap' | 'balanced' | 'strong'; preferFreeModels?: boolean }) =>
    invokeWithTimeout('ai:chat', config),
  aiCancel: () => invokeWithTimeout('ai:cancel'),
  aiListModels: (config: { provider: string; apiKey: string; baseUrl: string; modelBudget?: 'cheap' | 'balanced' | 'strong'; preferFreeModels?: boolean }) => invokeWithTimeout('ai:listModels', config),
  aiInlineComplete: (request: { requestId: string; path: string; language: string; prefix: string; suffix: string }) => invokeWithTimeout('ai:inlineComplete', request),
  aiInlineCancel: (requestId: string) => invokeWithTimeout('ai:inlineCancel', requestId),
  aiSelectionEdit: (request: { path: string; language: string; selection: string; before: string; after: string; instruction: string }) => invokeWithTimeout('ai:selectionEdit', request),
  aiSelectionEditCancel: (requestId: string) => invokeWithTimeout('ai:selectionEditCancel', requestId),
  onSelectionEditStream: (cb: (event: { requestId: string; type: 'chunk' | 'done' | 'cancelled' | 'error'; text?: string; error?: string; model?: string }) => void) => {
    const listener = (_e: unknown, payload: { requestId: string; type: 'chunk' | 'done' | 'cancelled' | 'error'; text?: string; error?: string; model?: string }) => cb(payload)
    ipcRenderer.on('ai:selectionEditStream', listener)
    return () => { ipcRenderer.removeListener('ai:selectionEditStream', listener) }
  },
  aiCompareStart: (request: CompareStartRequest) => invokeWithTimeout('ai:compareStart', request),
  aiCompareCancel: (compareId: string, paneIndex?: number) => invokeWithTimeout('ai:compareCancel', compareId, paneIndex),
  onCompareStream: (cb: (event: CompareStreamEvent) => void) => {
    const listener = (_e: unknown, payload: CompareStreamEvent) => cb(payload)
    ipcRenderer.on('ai:compareStream', listener)
    return () => { ipcRenderer.removeListener('ai:compareStream', listener) }
  },
  onAIStream: (cb: (token: string) => void) => {
    const listener = (_e: unknown, token: string) => cb(token)
    ipcRenderer.on('ai:stream', listener)
    return () => { ipcRenderer.removeListener('ai:stream', listener) }
  },

  // ═══ OS Shell ══════════════════════════════════════════════════════════════════
  // Open files and folders in native OS apps
  openPath: (targetPath: string) => invokeWithTimeout('shell:openPath', targetPath),
  showItemInFolder: (targetPath: string) => invokeWithTimeout('shell:showItemInFolder', targetPath),

  // ═══ Optional prerequisite installers ════════════════════════════════════════
  // The renderer supplies only an allowlisted item id, explicit consent, and a
  // user-confirmed expected hash. URLs are selected and verified in main.
  listPrerequisites: () => invokeWithTimeout('prerequisites:list'),
  openOfficialPrerequisite: (request: { id: SetupItemId; consent: boolean }) => invokeWithTimeout('prerequisites:openOfficial', request),
  downloadPrerequisite: (request: { id: SetupItemId; consent: boolean; expectedSha256: string }) => invokeWithTimeout('prerequisites:download', request),
  cancelPrerequisite: (id?: SetupItemId) => invokeWithTimeout('prerequisites:cancel', id),
  onPrerequisiteProgress: (cb: (progress: PrerequisiteProgress) => void) => {
    const listener = (_e: unknown, progress: PrerequisiteProgress) => cb(progress)
    ipcRenderer.on('prerequisites:progress', listener)
    return () => { ipcRenderer.removeListener('prerequisites:progress', listener) }
  },

  // ═══ Conversations ═════════════════════════════════════════════════════════════
  // Chat history stored locally in userData/conversations (one file per session)
  saveConversation: (session: ConversationInput) => invokeWithTimeout('conversations:save', session),
  listConversations: () => invokeWithTimeout('conversations:list'),
  deleteConversation: (id: string) => invokeWithTimeout('conversations:delete', id),
  updateConversation: (id: string, patch: { title?: string; pinned?: boolean }) => invokeWithTimeout('conversations:update', id, patch),
  exportConversation: (id: string, format?: 'json' | 'markdown') => invokeWithTimeout('conversations:export', id, format),
  importConversations: () => invokeWithTimeout('conversations:import'),
  listConversationFolders: () => invokeWithTimeout('conversations:foldersList'),
  createConversationFolder: (input: { name: string; pinned?: boolean } | string) => invokeWithTimeout('conversations:folderCreate', input),
  renameConversationFolder: (id: string, name: string) => invokeWithTimeout('conversations:folderRename', id, name),
  pinConversationFolder: (id: string, pinned: boolean) => invokeWithTimeout('conversations:folderPin', id, pinned),
  deleteConversationFolder: (id: string, mode: 'keep-chats' | 'delete-chats' = 'keep-chats') => invokeWithTimeout('conversations:folderDelete', id, mode),
  moveConversation: (id: string, folderId: string | null) => invokeWithTimeout('conversations:move', id, folderId),
  pinConversation: (id: string, pinned: boolean) => invokeWithTimeout('conversations:pin', id, pinned),

  // Privacy-redacted support metadata; excludes chats, code, filenames, paths, and API keys.
  exportDiagnostics: () => invokeWithTimeout('diagnostics:export'),
  readDiagnostics: () => invokeWithTimeout('diagnostics:read') as Promise<DiagnosticsViewerPayload>,
  copyDiagnostics: (text: string) => invokeWithTimeout('diagnostics:copy', text),
  recordDiagnostics: (event: { source: 'renderer' | 'unhandled'; severity: 'debug' | 'info' | 'warn' | 'error'; message: string; stack?: string }) => invokeWithTimeout('diagnostics:record', event),
  readAuditLog: () => invokeWithTimeout('audit:read'),
  exportAuditLog: () => invokeWithTimeout('audit:export'),

  // TypeScript/JavaScript language service.
  lspDiagnostics: (root: string, file: string) => invokeWithTimeout('lsp:diagnostics', root, file),
  lspDefinition: (root: string, file: string, line: number, column: number) => invokeWithTimeout('lsp:definition', root, file, line, column),
  lspReferences: (root: string, file: string, line: number, column: number) => invokeWithTimeout('lsp:references', root, file, line, column),
  lspRename: (root: string, file: string, line: number, column: number, newName: string) => invokeWithTimeout('lsp:rename', root, file, line, column, newName),

  // Local project memory and file recovery checkpoints
  projectMemoryLoad: (workspace: string, force = false) => invokeWithTimeout('projectMemory:load', workspace, force),
  projectNotesLoad: (workspace: string) => invokeWithTimeout('projectNotes:load', workspace),
  projectNotesSave: (workspace: string, content: string) => invokeWithTimeout('projectNotes:save', workspace, content),
  globalNotesLoad: () => invokeWithTimeout('globalNotes:load'),
  globalNotesSave: (content: string) => invokeWithTimeout('globalNotes:save', content),
  memoryList: (scope?: 'global' | 'workspace', workspace?: string) => invokeWithTimeout('memory:list', scope, workspace),
  memorySearch: (query: string, workspace?: string) => invokeWithTimeout('memory:search', query, workspace),
  memorySave: (input: { id?: string; scope?: 'global' | 'workspace'; workspace?: string; content: string; semantic?: boolean }) => invokeWithTimeout('memory:save', input),
  memoryDelete: (id: string) => invokeWithTimeout('memory:delete', id),
  memoryClear: (scope?: 'global' | 'workspace', workspace?: string) => invokeWithTimeout('memory:clear', scope, workspace),
  workspaceRulesLoad: (workspace: string, mentions: string[] = []) => invokeWithTimeout('workspaceRules:load', workspace, mentions),
  listCheckpoints: (sessionId: string) => invokeWithTimeout('checkpoints:list', sessionId),
  restoreCheckpoint: (sessionId: string, checkpointId: string) => invokeWithTimeout('checkpoints:restore', sessionId, checkpointId),

  // Workspace `.agents/mcp.json` status, one-time approval, and revoke
  repoMcpStatus: () => invokeWithTimeout('repoMcp:status') as Promise<RepoMcpConfigStatus | { error: string }>,
  repoMcpApprove: () => invokeWithTimeout('repoMcp:approve') as Promise<{ success: true; status: RepoMcpConfigStatus } | { error: string }>,
  repoMcpRevoke: () => invokeWithTimeout('repoMcp:revoke') as Promise<{ success: true; disconnected: string[]; status: RepoMcpConfigStatus } | { error: string }>,

  // Packaged-app updates with release metadata integrity checks
  updateStatus: () => invokeWithTimeout('updates:status'),
  checkForUpdates: () => invokeWithTimeout('updates:check'),
  installUpdate: () => invokeWithTimeout('updates:install'),
  onUpdateStatus: (cb: (status: UpdateStatus) => void) => {
    const listener = (_e: unknown, status: UpdateStatus) => cb(status)
    ipcRenderer.on('updates:status', listener)
    return () => { ipcRenderer.removeListener('updates:status', listener) }
  },
})

function reportRendererError(message: string, stack?: string, source: 'renderer' | 'unhandled' = 'renderer'): void {
  void ipcRenderer.invoke('diagnostics:record', {
    source,
    severity: 'error',
    message,
    ...(stack ? { stack } : {}),
  }).catch(() => {})
}

window.addEventListener('error', (event) => {
  reportRendererError(event.message || 'Unhandled renderer error', event.error?.stack)
})
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason instanceof Error ? event.reason.message : String(event.reason)
  reportRendererError(reason, event.reason instanceof Error ? event.reason.stack : undefined, 'unhandled')
})

export type ConversationMessage = { id: string; role: 'user' | 'assistant' | 'system'; content: string; timestamp: number; compared?: import('../src/types').ComparedReply[] }
export type CheckpointSummary = { id: string; sessionId: string; createdAt: number; label: string; files: string[]; workspace?: string; taskId?: string; status?: 'pending' | 'finalized' }
export type UpdateStatus = { state: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'current' | 'error' | 'unavailable'; message: string; version?: string; percent?: number }
export type PrerequisiteCatalogItem = SetupDefinition
export type PrerequisiteProgress = {
  id: SetupItemId
  state: 'queued' | 'downloading' | 'verifying' | 'launching' | 'ready' | 'cancelled' | 'failed'
  bytesReceived: number
  totalBytes?: number
  percent?: number
  message?: string
}
export type PrerequisiteDownloadResult =
  | { success: true; path: string; sha256: string; bytes: number }
  | { success: false; cancelled?: boolean; error: string }
export type ConversationBranch = { id: string; label?: string; parentBranchId?: string; forkedFromMessageId?: string; createdAt?: number; messages: ConversationMessage[] }
export type ConversationInput = { id: string; title?: string; createdAt?: number; messages: ConversationMessage[]; branches?: ConversationBranch[]; activeBranchId?: string; earlierMessages?: ConversationMessage[]; pinnedSummary?: string; parentSessionId?: string; forkedFromMessageId?: string; pinned?: boolean; pinnedAt?: number; folderId?: string | null; personaId?: string; summary?: string; resume?: Record<string, unknown> }
export type ConversationRecord = ConversationInput & { version: number; title: string; createdAt: number; updatedAt: number }
export type ConversationFolder = { id: string; name: string; createdAt: number; pinned: boolean }
export type ConversationFolderState = { schemaVersion: number; folders: ConversationFolder[]; readOnly: boolean; error?: string; migratedFromV1: boolean }
export type LspLocation = { path: string; line: number; column: number; preview: string }
export type LspDiagnostic = LspLocation & { message: string; severity: 'error' | 'warning' | 'info' }
export type LspRenameResult = { replacements: number; updatedFiles: string[]; errors: { path: string; error: string }[] }
export type VsCodeBridgeStatus = {
  connected: boolean
  bridgeFile: string
  commandsPending: number
  ageSeconds?: number
  message: string
  setup: {
    vscodeAvailable: boolean
    vscodeCommand?: string
    vscodeVersion?: string
    vsixPath: string
    installReady: boolean
    installCommand?: string
    downloadUrl: string
    message: string
  }
  state: null | {
    version: 1
    workspacePath: string
    updatedAt: number
    activeFile?: string
    activeLanguage?: string
    selection?: { text: string; startLine: number; startColumn: number; endLine: number; endColumn: number }
    visibleFiles: string[]
    openFiles: string[]
    index?: { updatedAt: number; files: number; symbols: number; imports?: number; dependencies?: number; snippets?: number; semanticFiles?: number; bytes?: number }
    ai?: {
      provider: string
      baseUrl: string
      model: string
      ok: boolean
      checkedAt: number
      latencyMs: number
      models: string[]
      message: string
      inline?: { ai: number; local: number; failed: number; lastLatencyMs: number; lastAt: number }
    }
    preview?: {
      file: string
      preview: string
      createdAt: number
      updatedAt: number
      hunks: number
      additions: number
      deletions: number
    }
  }
  lastResult?: { id: string; updatedAt: number; ok: boolean; message: string; action?: string }
}
export type AiChatResult =
  | { content: string; model?: string; models?: string[] }
  | { error: string; kind?: 'auth' | 'retry-model' | 'other' | 'cancelled'; status?: number; models?: string[] }

export type ElectronAPI = {
  platform: NodeJS.Platform
  windowRole: 'main' | 'ide'
  openIdeWindow: () => Promise<{ opened: boolean; created: boolean }>
  focusMainWindow: () => Promise<{ success: boolean; error?: string }>
  getSharedState: () => Promise<SharedAppState | null>
  publishSharedState: (state: SharedAppState) => void
  onSharedState: (cb: (state: SharedAppState) => void) => () => void
  onEditorFlushDirty: (cb: () => void) => () => void
  ackEditorFlushDirty: () => void
  onWorkspaceTrustRejected: (cb: (payload: { path?: string; message: string }) => void) => () => void
  qaSetDialogSequence?: (choices: string[]) => Promise<{ success: boolean }>
  qaSetDirtyState?: (filePath: string, content: string) => Promise<{ success: boolean }>
  qaCloseWindow?: () => Promise<{ success: boolean }>
  openDirectory: () => Promise<string | null>
  workspaceGet?: () => Promise<{ workspace: import('../src/lib/workspaceRoots').WorkspaceInfo | null; corrupt: boolean; corruptMessage?: string } | null>
  workspaceAddRoot?: () => Promise<{ workspace?: import('../src/lib/workspaceRoots').WorkspaceInfo; root?: import('../src/lib/workspaceRoots').WorkspaceRootInfo; error?: string; cancelled?: boolean } | null>
  workspaceRemoveRoot?: (rootId: string) => Promise<{ workspace?: import('../src/lib/workspaceRoots').WorkspaceInfo; error?: string } | null>
  workspaceRecoverCorrupt?: () => Promise<{ workspace?: import('../src/lib/workspaceRoots').WorkspaceInfo | null; backupPath?: string; error?: string } | null>
  onWorkspaceChanged?: (cb: (payload: { workspace: import('../src/lib/workspaceRoots').WorkspaceInfo | null; corrupt: boolean; corruptMessage?: string }) => void) => () => void
  pickContext: (workspacePath: string) => Promise<string[] | { error: string }>
  readDirectory: (dirPath: string) => Promise<FileEntry[] | { error: string }>
  readFile: (filePath: string) => Promise<{ content: string; path: string } | { error: string }>
  writeFile: (filePath: string, content: string) => Promise<{ success: boolean } | { error: string }>
  getParentPath: (dirPath: string) => Promise<string>
  createFile: (filePath: string) => Promise<{ success: boolean } | { error: string }>
  createDirectory: (dirPath: string) => Promise<{ success: boolean } | { error: string }>
  deleteFile: (filePath: string) => Promise<{ success: boolean } | { error: string }>
  rename: (oldPath: string, newPath: string, operationId?: string) => Promise<{ success: boolean } | { error: string; cancelled?: boolean }>
  cancelRename: (operationId: string) => Promise<{ success: boolean }>
  onRenameProgress: (cb: (progress: MoveProgress) => void) => () => void
  walkDirectory: (dirPath: string) => Promise<{ name: string; path: string; isDirectory: boolean }[]>
  workspaceSearch: (options: Record<string, unknown>) => Promise<Record<string, unknown>>
  workspaceSearchCancel: (searchId: string) => Promise<{ success: boolean; alreadyDone?: boolean }>
  gitStatus: (repoPath: string) => Promise<GitStatus | { error: string }>
  gitDiff: (repoPath: string, filePath?: string) => Promise<string | { error: string }>
  gitDiffStaged: (repoPath: string) => Promise<string | { error: string }>
  gitApplyPatch: (repoPath: string, patch: string, opts?: { reverse?: boolean; cached?: boolean }) => Promise<{ success: boolean } | { error: string }>
  gitCommit: (repoPath: string, message: string) => Promise<{ success: boolean; summary?: string } | { error: string }>
  gitCommitStaged: (repoPath: string, message: string) => Promise<{ success: boolean; summary?: string } | { error: string }>
  gitPush: (repoPath: string, branch?: string) => Promise<{ success: boolean } | { error: string }>
  gitPull: (repoPath: string) => Promise<{ success: boolean; summary?: string } | { error: string }>
  gitInit: (repoPath: string) => Promise<{ success: boolean } | { error: string }>
  gitLog: (repoPath: string, count?: number) => Promise<GitLogEntry[] | { error: string }>
  gitFileLog: (repoPath: string, filePath: string, count?: number) => Promise<GitLogEntry[] | { error: string }>
  gitIsRepo: (dirPath: string) => Promise<boolean>
  gitBranches: (repoPath: string) => Promise<{ current: string; branches: string[] } | { error: string }>
  gitCreateBranch: (repoPath: string, branchName: string) => Promise<{ success: boolean } | { error: string }>
  gitSwitchBranch: (repoPath: string, branchName: string) => Promise<{ success: boolean } | { error: string }>
  gitDeleteBranch: (repoPath: string, branchName: string) => Promise<{ success: boolean } | { error: string }>
  gitStash: (repoPath: string) => Promise<{ success: boolean; message?: string } | { error: string }>
  gitStashPop: (repoPath: string) => Promise<{ success: boolean } | { error: string }>
  gitStage: (repoPath: string, files: string[]) => Promise<{ success: boolean } | { error: string }>
  gitUnstage: (repoPath: string, files: string[]) => Promise<{ success: boolean } | { error: string }>
  gitWorktrees: (repoPath: string) => Promise<Array<{ path: string; branch?: string; head?: string; detached?: boolean }> | { error: string }>
  gitCreateWorktree: (repoPath: string, branch: string, startPoint?: string) => Promise<{ success: boolean; path?: string; branch?: string } | { error: string }>
  gitRemoveWorktree: (repoPath: string, worktreePath: string) => Promise<{ success: boolean } | { error: string }>
  gitCreateDraftPr: (request: { repoPath: string; branch: string; base: string; title: string; body: string }) => Promise<{ success: boolean; url?: string } | { error: string }>
  terminalCreate: (termId: string, cwd: string) => Promise<{ success: boolean } | { error: string }>
  terminalWrite: (termId: string, data: string) => Promise<void>
  terminalResize: (termId: string, cols: number, rows: number) => Promise<void>
  terminalKill: (termId: string) => Promise<void>
  onTerminalData: (cb: (termId: string, data: string) => void) => void
  onTerminalExit: (cb: (termId: string, exitCode: number) => void) => void
  toolExecute: (tool: { name: string; args: Record<string, any>; workspace?: string; sessionId?: string; taskId?: string; activityRunId?: string; workingMode?: 'plan' | 'build' | 'multitask' | 'ask' | 'review' | 'debug' }) => Promise<{ result?: string; error?: string }>
  publishAgentActivity: (event: AgentActivityEvent) => void
  onAgentActivity: (cb: (event: AgentActivityEvent) => void) => () => void
  cancelAgentActivity: (runId?: string) => void
  onRepoIndexStatus: (cb: (status: RepoIndexStatus) => void) => () => void
  semanticIndexStatus: () => Promise<SemanticIndexStatus>
  semanticIndexRebuild: () => Promise<{ ok: true; status: SemanticIndexStatus } | { ok: false; error: string }>
  semanticIndexClear: () => Promise<{ ok: true; success: true; status: SemanticIndexStatus } | { ok: false; error: string }>
  semanticIndexQuery: (text: string, k?: number) => Promise<{ ok: true; hits: SemanticIndexHit[]; modelId?: string; root: string } | { ok: false; error: string }>
  onSemanticIndexStatus: (cb: (status: SemanticIndexStatus) => void) => () => void
  resolveContextMentions: (payload: { mentions: ContextMentionRequest[]; query?: string }) => Promise<ResolveContextMentionsResponse>
  contextMentionSymbols: () => Promise<{ symbols: SymbolMentionCandidate[] }>
  vscodeStatus: (workspace: string) => Promise<VsCodeBridgeStatus | { error: string }>
  vscodeInstallBridge: () => Promise<{ result?: string; error?: string }>
  vscodeOpenWorkspace: (workspace: string) => Promise<{ result?: string; error?: string }>
  onCheckpointCreated: (cb: (checkpoint: CheckpointSummary) => void) => () => void
  onCheckpointUpdated: (cb: (checkpoint: CheckpointSummary) => void) => () => void
  loadSettings: () => Promise<Settings>
  saveSettings: (settings: Settings) => Promise<{ success: boolean } | { error: string }>
  ollamaModels: () => Promise<{ models: string[] } | { error: string }>
  localModelsStatus: () => Promise<any>
  localModelsSaveSettings: (patch: any) => Promise<{ success: boolean } | { error: string }>
  localModelsSetHfToken: (token: string) => Promise<{ success: boolean; configured?: boolean }>
  localModelsClearHfToken: () => Promise<{ success: boolean }>
  localModelsPickFile: () => Promise<{ path?: string; cancelled?: boolean }>
  localModelsAddFile: (filePath: string, mode: 'copy' | 'reference') => Promise<any>
  localModelsListHf: (repoOrUrl: string) => Promise<any[]>
  localModelsDownload: (request: any) => Promise<any>
  localModelsCancel: (id: string) => Promise<{ success: boolean }>
  localModelsCancelDownload: (id: string) => Promise<{ success: boolean }>
  localModelsDownloadStatus: (id: string) => Promise<any>
  onLocalModelsProgress: (cb: (progress: { id: string; bytes: number; total: number }) => void) => () => void
  onLocalModelsDone: (cb: (payload: { id: string; model: any }) => void) => () => void
  onLocalModelsError: (cb: (payload: { id: string; error: string }) => void) => () => void
  localModelsLoad: (id: string, override?: boolean) => Promise<any>
  localModelsUnload: () => Promise<{ success: boolean }>
  localModelsDelete: (id: string) => Promise<any>
  localModelsChat: (prompt: string) => Promise<{ content: string } | { error: string }>
  connectorCatalog: () => Promise<any[]>
  connectorState: () => Promise<Array<{ id: string; connected: boolean }>>
  connectorConnect: (id: string, endpoint?: string) => Promise<{ success: boolean; accountLabel?: string; error?: string }>
  connectorCancel: (id: string) => Promise<{ success: boolean; error?: string }>
  connectorDisconnect: (id: string) => Promise<{ success: boolean; error?: string }>
  connectorTest: (id: string) => Promise<{ success: boolean; id: string; message?: string; error?: string }>
  connectorLogs: (id: string) => Promise<{ id: string; entries: string[] }>
  scheduledTasksList: () => Promise<any>
  scheduledTaskSave: (task: any) => Promise<any>
  scheduledTaskDelete: (id: string) => Promise<{ success: boolean }>
  scheduledTaskPause: (id: string, enabled: boolean) => Promise<{ success: boolean }>
  scheduledTasksConfig: (config: { enabled?: boolean; maxRunsPerHour?: number }) => Promise<any>
  scheduledTaskRunNow: (id: string) => Promise<any>
  scheduledTaskDecision: (taskId: string, runId: string, approved: boolean) => Promise<any>
  scheduledTaskComplete: (taskId: string, runId: string, status: 'completed' | 'failed', detail: string) => Promise<any>
  computerUseStop: () => Promise<{ success: boolean }>
  computerUseEnable: () => Promise<{ success: boolean }>
  computerUseState: () => Promise<{ stopped: boolean }>
  terminalSandboxPrepareImage: () => Promise<{ success: boolean; error?: string }>
  onScheduledTaskApproval: (cb: (payload: { taskId: string; runId: string; taskName?: string; prompt: string }) => void) => () => void
  onScheduledTaskExecute: (cb: (payload: { taskId: string; runId: string; taskName?: string; prompt: string }) => void) => () => void
  ollamaPullSmallModel: (request: { consent: boolean; model: string }) => Promise<{ success: true } | { error: string }>
  aiChat: (config: { provider: string; apiKey: string; baseUrl: string; model: string; messages: any[]; stream?: boolean; autoSelect?: boolean; knownModels?: string[]; modelPerformance?: Record<string, unknown>; taskKind?: string; modelBudget?: 'cheap' | 'balanced' | 'strong'; preferFreeModels?: boolean }) =>
    Promise<AiChatResult>
  aiCancel: () => Promise<{ success: boolean }>
  aiListModels: (config: { provider: string; apiKey: string; baseUrl: string; modelBudget?: 'cheap' | 'balanced' | 'strong'; preferFreeModels?: boolean }) => Promise<string[]>
  aiInlineComplete: (request: { requestId: string; path: string; language: string; prefix: string; suffix: string }) => Promise<{ text: string; cancelled?: boolean; error?: string; model?: string }>
  aiInlineCancel: (requestId: string) => Promise<{ success: boolean }>
  aiSelectionEdit: (request: { path: string; language: string; selection: string; before: string; after: string; instruction: string }) => Promise<{ requestId: string }>
  aiSelectionEditCancel: (requestId: string) => Promise<{ success: boolean }>
  onSelectionEditStream: (cb: (event: { requestId: string; type: 'chunk' | 'done' | 'cancelled' | 'error'; text?: string; error?: string; model?: string }) => void) => () => void
  aiCompareStart: (request: CompareStartRequest) => Promise<CompareStartResult>
  aiCompareCancel: (compareId: string, paneIndex?: number) => Promise<{ success: boolean; error?: string }>
  onCompareStream: (cb: (event: CompareStreamEvent) => void) => () => void
  onAIStream: (cb: (token: string) => void) => () => void
  openPath: (targetPath: string) => Promise<void>
  showItemInFolder: (targetPath: string) => Promise<void>
  listPrerequisites: () => Promise<PrerequisiteCatalogItem[]>
  openOfficialPrerequisite: (request: { id: SetupItemId; consent: boolean }) => Promise<{ success: boolean; error?: string }>
  downloadPrerequisite: (request: { id: SetupItemId; consent: boolean; expectedSha256: string }) => Promise<PrerequisiteDownloadResult>
  cancelPrerequisite: (id?: SetupItemId) => Promise<{ success: boolean; error?: string }>
  onPrerequisiteProgress: (cb: (progress: PrerequisiteProgress) => void) => () => void
  saveConversation: (session: ConversationInput) => Promise<{ success: boolean; id: string; updatedAt: number } | { error: string }>
  listConversations: () => Promise<ConversationRecord[] | { error: string }>
  deleteConversation: (id: string) => Promise<{ success: boolean } | { error: string }>
  updateConversation: (id: string, patch: { title?: string; pinned?: boolean }) => Promise<ConversationRecord | { error: string }>
  exportConversation: (id: string, format?: 'json' | 'markdown') => Promise<{ success?: boolean; cancelled?: boolean; path?: string; error?: string }>
  importConversations: () => Promise<ConversationRecord[] | { error: string }>
  listConversationFolders: () => Promise<ConversationFolderState | { error: string }>
  createConversationFolder: (input: { name: string; pinned?: boolean } | string) => Promise<{ folder: ConversationFolder } | { error: string }>
  renameConversationFolder: (id: string, name: string) => Promise<{ folder: ConversationFolder } | { error: string }>
  pinConversationFolder: (id: string, pinned: boolean) => Promise<{ folder: ConversationFolder } | { error: string }>
  deleteConversationFolder: (id: string, mode?: 'keep-chats' | 'delete-chats') => Promise<{ success: true; folderId: string; mode: 'keep-chats' | 'delete-chats'; conversationIds: string[] } | { error: string }>
  moveConversation: (id: string, folderId: string | null) => Promise<{ success: true } | { error: string }>
  pinConversation: (id: string, pinned: boolean) => Promise<{ success: true } | { error: string }>
  exportDiagnostics: () => Promise<{ success?: boolean; cancelled?: boolean; path?: string; error?: string }>
  readDiagnostics: () => Promise<DiagnosticsViewerPayload>
  copyDiagnostics: (text: string) => Promise<{ success: boolean; error?: string }>
  recordDiagnostics: (event: { source: 'renderer' | 'unhandled'; severity: 'debug' | 'info' | 'warn' | 'error'; message: string; stack?: string }) => Promise<{ success: boolean; error?: string }>
  readAuditLog: () => Promise<Array<{ action: string; outcome: string; tool?: string; risk?: string; reasonCode?: string; targetCount?: number; timestamp: string }>>
  exportAuditLog: () => Promise<{ success?: boolean; cancelled?: boolean; path?: string; error?: string }>
  lspDiagnostics: (root: string, file: string) => Promise<LspDiagnostic[] | { error: string }>
  lspDefinition: (root: string, file: string, line: number, column: number) => Promise<LspLocation | null | { error: string }>
  lspReferences: (root: string, file: string, line: number, column: number) => Promise<LspLocation[] | { error: string }>
  lspRename: (root: string, file: string, line: number, column: number, newName: string) => Promise<LspRenameResult | { error: string }>
  projectMemoryLoad: (workspace: string, force?: boolean) => Promise<{ content: string; updatedAt: number; fingerprint: string } | { error: string }>
  projectNotesLoad: (workspace: string) => Promise<{ version: 1; workspace: string; updatedAt: number; content: string } | { error: string }>
  projectNotesSave: (workspace: string, content: string) => Promise<{ version: 1; workspace: string; updatedAt: number; content: string } | { error: string }>
  globalNotesLoad: () => Promise<{ version: 1; updatedAt: number; content: string }>
  globalNotesSave: (content: string) => Promise<{ version: 1; updatedAt: number; content: string }>
  memoryList: (scope?: 'global' | 'workspace', workspace?: string) => Promise<Array<{ id: string; scope: 'global' | 'workspace'; workspace?: string; content: string; createdAt: number; updatedAt: number }>>
  memoryExport: (scope?: 'global' | 'workspace', workspace?: string) => Promise<Array<{ id: string; scope: 'global' | 'workspace'; workspace?: string; content: string; createdAt: number; updatedAt: number }>>
  memorySemanticStatus: () => Promise<{ available: boolean; modelId?: string; notice?: string }>
  memorySearch: (query: string, workspace?: string) => Promise<Array<{ id: string; scope: 'global' | 'workspace'; workspace?: string; content: string; createdAt: number; updatedAt: number }>>
  memorySave: (input: { id?: string; scope?: 'global' | 'workspace'; workspace?: string; content: string; semantic?: boolean }) => Promise<{ id: string; scope: 'global' | 'workspace'; workspace?: string; content: string; createdAt: number; updatedAt: number; indexing?: boolean; notice?: string } | { error: string }>
  memoryDelete: (id: string) => Promise<{ deleted: boolean }>
  memoryClear: (scope?: 'global' | 'workspace', workspace?: string) => Promise<{ cleared: number }>
  workspaceRulesLoad: (workspace: string, mentions?: string[]) => Promise<WorkspaceRules | { error: string }>
  listCheckpoints: (sessionId: string) => Promise<CheckpointSummary[] | { error: string }>
  restoreCheckpoint: (sessionId: string, checkpointId: string) => Promise<{ success: boolean; restored: string[]; removed: string[]; skipped: string[]; workspace: string } | { error: string }>
  repoMcpStatus: () => Promise<RepoMcpConfigStatus | { error: string }>
  repoMcpApprove: () => Promise<{ success: true; status: RepoMcpConfigStatus } | { error: string }>
  repoMcpRevoke: () => Promise<{ success: true; disconnected: string[]; status: RepoMcpConfigStatus } | { error: string }>
  updateStatus: () => Promise<UpdateStatus>
  checkForUpdates: () => Promise<UpdateStatus>
  installUpdate: () => Promise<{ success: boolean } | { error: string }>
  onUpdateStatus: (cb: (status: UpdateStatus) => void) => () => void
}

type FileEntry = { name: string; isDirectory: boolean; path: string; isSymlink?: boolean }
type GitStatus = {
  branch: string; tracking: string; ahead: number; behind: number;
  staged: string[]; modified: string[]; not_added: string[]; deleted: string[];
  renamed: { from: string; to: string }[]; isClean: boolean
}
type GitLogEntry = { hash: string; date: string; message: string; author: string }
type ProviderConfig = {
  id: string
  name: string
  apiKey: string
  baseUrl: string
  model: string
  models?: string[]
  modelsUpdatedAt?: number
  performance?: any
}
type Settings = import('../src/types').Settings & {
  providers: ProviderConfig[]
  activeProvider: string
  workspacePath: string
  customRules?: string
  planMode?: boolean
  teamMode?: 'off' | 'auto' | 'always'
  teamPreset?: 'default' | 'coding' | 'research' | 'csv' | 'security'
  teamTokenBudget?: 'cheap' | 'balanced' | 'strong'
  dynamicTeam?: boolean
  teamProfile?: { analyst?: string; executor?: string; reviewer?: string; verifier?: string }
  permissionMode?: 'always' | 'ask-risky' | 'auto' | 'ask-all-writes' | 'trusted'
  browserToolEnabled?: boolean
  autoUpdate?: boolean
}
