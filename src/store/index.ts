/**
 * @author Virender Dhiman
 * @year 2025
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * PIT Agent — Zustand State Store
 *
 * Centralized state management for the entire application.
 * All UI state flows through this store — no prop drilling.
 *
 * State slices:
 * - Workspace: current directory, workspace path
 * - Navigation: active panel, command palette visibility
 * - Layout: terminal visibility, editor height
 * - File Browser: files, selected file, open tabs, dirty state
 * - Git: status, log, diff, branches, repo detection
 * - Chat: messages, streaming, loading state
 * - Tasks: agent task tracking with steps
 * - Terminal: tab management, PTY instances
 * - Sessions: conversation history persistence
 * - Plan Mode: toggle for plan-before-execute mode
 * - Settings: providers, API keys, workspace, custom rules
 */
import { create } from 'zustand'
import { estimateCost, normalizePricingTable } from '../lib/costTable'
import { normalizeDataToolSettings } from '../lib/dataToolSettings'
import {
  anyTabDirty,
  applyEditToTab,
  collectDirtyFiles,
  createCleanTab,
  markTabDirty,
  markTabSaved as markTabSavedState,
  setSavedAltVersion,
  type DirtyFileSnapshot,
  type EditorTabState,
} from '../lib/editorTabs'
import { getEditorModel } from '../lib/editorModels'
import type {
  FileEntry, GitStatus, GitLogEntry, GitBranchInfo, ChatMessage, ChatBranch, ChatSession, ChatFolder, TerminalEntry, TerminalTab,
  Settings, ProviderConfig, Panel, AgentTask, CheckpointSummary, ToolExecutionSummary, VerificationSummary, RepoIndexStatus,
} from '../types'
import { buildConversationSummary, compactConversation, summarizeMessages } from '../lib/chatControl'
import { PERSONA_OFF_ID } from '../lib/personas'
import { MAX_RECENT_FILES, type PaletteMode } from '../lib/paletteSearch'
import { MAX_AGENT_ACTIVITY_DETAIL_CHARS, MAX_AGENT_ACTIVITY_STEPS } from '../lib/agentActivity'
import type { WorkspaceRootInfo } from '../lib/workspaceRoots'

export const AUTOSAVE_DELAY_MS = 800
export const MAX_SESSIONS_IN_MEMORY = 100

export type EditorPaneId = 'primary' | 'secondary'
/** horizontal = panes side by side (Split Right); vertical = panes stacked (Split Down). */
export type EditorSplit = 'none' | 'horizontal' | 'vertical'

function tabAltVersion(path: string): number | null {
  const model = getEditorModel(path)
  if (!model || model.isDisposed()) return null
  return model.getAlternativeVersionId()
}

let autosaveTimer: ReturnType<typeof setTimeout> | null = null
let autosaveInFlight: Promise<void> | null = null

function trackAutosave(pending: Promise<void>): Promise<void> {
  autosaveInFlight = pending
  void pending.then(
    () => { if (autosaveInFlight === pending) autosaveInFlight = null },
    () => { if (autosaveInFlight === pending) autosaveInFlight = null },
  )
  return pending
}

function newSessionId() {
  return `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function newBranchId() {
  return `branch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function branchLabel(branches: ChatBranch[]): string {
  return branches.length === 0 ? 'Main' : `Branch ${branches.length + 1}`
}

/** Returns the branch list with the active branch synced to the current messages. */
function branchesWithActive(state: { branches: ChatBranch[]; activeBranchId: string | null; messages: ChatMessage[] }): ChatBranch[] {
  const activeId = state.activeBranchId || state.branches[state.branches.length - 1]?.id || 'main'
  if (state.branches.some((branch) => branch.id === activeId)) {
    return state.branches.map((branch) => (branch.id === activeId ? { ...branch, messages: state.messages } : branch))
  }
  return [...state.branches, { id: activeId, label: branchLabel(state.branches), createdAt: state.messages[0]?.timestamp || Date.now(), messages: state.messages }]
}

/** Restores branch state for a session; legacy flat-message sessions get one Main branch. */
function restoreBranches(
  messages: ChatMessage[],
  branches?: ChatBranch[],
  activeBranchId?: string,
): { branches: ChatBranch[]; activeBranchId: string; messages: ChatMessage[] } {
  const list = Array.isArray(branches)
    ? branches.filter((branch) => branch && typeof branch.id === 'string' && Array.isArray(branch.messages))
    : []
  if (list.length === 0) {
    return {
      branches: [{ id: 'main', label: 'Main', createdAt: messages[0]?.timestamp || Date.now(), messages }],
      activeBranchId: 'main',
      messages,
    }
  }
  const activeId = activeBranchId && list.some((branch) => branch.id === activeBranchId) ? activeBranchId : list[0].id
  const active = list.find((branch) => branch.id === activeId) || list[0]
  return { branches: list, activeBranchId: active.id, messages: active.messages }
}

function stripContextHint(content: string): string {
  const index = content.indexOf('\n\nAttached context:')
  return (index >= 0 ? content.slice(0, index) : content).trim()
}

/** Pinned chats first (newest pin on top), then most recently updated. */
export function sortSessions(sessions: ChatSession[]): ChatSession[] {
  return [...sessions].sort((a, b) =>
    Number(!!b.pinned) - Number(!!a.pinned)
    || (b.pinned && a.pinned ? (b.pinnedAt || b.updatedAt) - (a.pinnedAt || a.updatedAt) : 0)
    || b.updatedAt - a.updatedAt)
}

/** Pinned folders first, then by name. */
export function sortFolders(folders: ChatFolder[]): ChatFolder[] {
  return [...folders].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || a.name.localeCompare(b.name))
}

export function sessionTitle(messages: ChatMessage[]): string {
  const first = messages.find((m) => m.role === 'user')?.content.trim() || ''
  const line = first.split('\n')[0].trim()
  return line ? line.slice(0, 80) : 'Untitled chat'
}

/** Only conversations with at least one user message are worth keeping. */
function isPersistable(messages: ChatMessage[]) {
  return messages.some((m) => m.role === 'user')
}

function toStoredMessages(messages: ChatMessage[]) {
  return messages.map(({ id, role, content, timestamp, activity, compared }) => ({
    id, role, content, timestamp,
    ...(compared && compared.length > 0 ? { compared } : {}),
    ...(activity ? {
      activity: {
        ...activity,
        steps: activity.steps.slice(-MAX_AGENT_ACTIVITY_STEPS).map((step) => ({
          ...step,
          ...(step.details ? { details: step.details.slice(-MAX_AGENT_ACTIVITY_DETAIL_CHARS) } : {}),
        })),
      },
    } : {}),
  }))
}

function summaryMessage(summary: string): ChatMessage {
  return { id: `summary-${Date.now()}`, role: 'system', content: summary, timestamp: Date.now() }
}

interface AppState {
  // Workspace
  workspacePath: string
  setWorkspacePath: (path: string) => void
  workspaceRoots: WorkspaceRootInfo[]
  setWorkspaceRoots: (roots: WorkspaceRootInfo[]) => void
  workspaceCorrupt: boolean
  workspaceCorruptMessage: string
  setWorkspaceCorrupt: (corrupt: boolean, message?: string) => void

  // Navigation
  activePanel: Panel
  setActivePanel: (panel: Panel) => void
  advancedSettingsRequested: boolean
  requestAdvancedSettings: (requested: boolean) => void
  settingsPageRequested: string | null
  requestSettingsPage: (page: string | null) => void

  // Command Palette
  showCommandPalette: boolean
  paletteMode: PaletteMode
  toggleCommandPalette: () => void
  openCommandPalette: (mode: PaletteMode) => void
  setPaletteMode: (mode: PaletteMode) => void
  setShowCommandPalette: (show: boolean) => void
  recentFiles: string[]
  recordRecentFile: (path: string) => void

  // Layout
  showTerminal: boolean
  toggleTerminal: () => void
  editorHeight: number
  setEditorHeight: (h: number) => void

  // File Browser
  currentDirectory: string
  setCurrentDirectory: (path: string) => void
  files: FileEntry[]
  setFiles: (files: FileEntry[]) => void
  selectedFile: string | null
  setSelectedFile: (path: string | null) => void
  openFiles: string[]
  addOpenFile: (path: string) => void
  closeOpenFile: (path: string) => void
  /** Editor split state (runtime only; 2 panes max, not saved to sessions or shared state). */
  editorSplit: EditorSplit
  paneFiles: { primary: string | null; secondary: string | null }
  activePane: EditorPaneId
  splitEditor: (direction: Exclude<EditorSplit, 'none'>, path?: string | null) => void
  closeSplit: () => void
  focusPane: (pane: EditorPaneId) => void
  setPaneFile: (pane: EditorPaneId, path: string | null) => void
  /** Per-path editor buffers (content + version ids). Monaco models live outside the store. */
  openTabs: Record<string, EditorTabState>
  ensureOpenTab: (path: string, content: string) => void
  applyTabEdit: (path: string, content: string) => void
  markTabSaved: (path: string, content?: string, savedAltVersionId?: number | null) => void
  setTabSavedAltVersion: (path: string, savedAltVersionId: number) => void
  retargetOpenTab: (oldPath: string, newPath: string) => void
  getDirtyFiles: () => DirtyFileSnapshot[]
  fileContent: string
  setFileContent: (content: string) => void
  fileDirty: boolean
  setFileDirty: (dirty: boolean) => void
  dirtyFiles: DirtyFileSnapshot[]
  expandedDirs: Set<string>
  toggleDir: (path: string) => void

  // All files (for search)
  allFiles: { name: string; path: string; isDirectory: boolean }[]
  setAllFiles: (files: { name: string; path: string; isDirectory: boolean }[]) => void
  repoIndexStatus: RepoIndexStatus
  setRepoIndexStatus: (status: RepoIndexStatus) => void

  // Search results
  searchResults: string | null
  setSearchResults: (results: string | null) => void

  // Git
  refreshGit: () => Promise<void>
  gitStatus: GitStatus | null
  setGitStatus: (status: GitStatus | null) => void
  gitLog: GitLogEntry[]
  setGitLog: (log: GitLogEntry[]) => void
  gitDiff: string
  setGitDiff: (diff: string) => void
  isRepo: boolean
  setIsRepo: (val: boolean) => void
  gitBranches: GitBranchInfo | null
  setGitBranches: (info: GitBranchInfo | null) => void

  // Chat
  messages: ChatMessage[]
  branches: ChatBranch[]
  activeBranchId: string | null
  addMessage: (msg: ChatMessage) => void
  updateMessage: (id: string, updates: Partial<ChatMessage>) => void
  editCommittedMessage: (messageId: string, content: string) => { text: string; userContent: string; userMessageId: string } | null
  regenerateReply: (messageId: string) => { text: string; userContent: string; userMessageId: string } | null
  switchBranch: (branchId: string) => void
  clearMessages: () => void
  chatLoading: boolean
  setChatLoading: (loading: boolean) => void
  streamingContent: string
  setStreamingContent: (content: string) => void
  appendStreamingContent: (token: string) => void

  // Tool calls
  toolResults: Map<string, string>
  setToolResult: (id: string, result: string) => void
  toolExecutions: ToolExecutionSummary[]
  recordToolExecution: (run: ToolExecutionSummary) => void
  latestCheckpoint: CheckpointSummary | undefined
  setLatestCheckpoint: (checkpoint: CheckpointSummary | undefined) => void
  checkpoints: CheckpointSummary[]
  recordCheckpoint: (checkpoint: CheckpointSummary) => void
  clearRestoredCheckpoint: (sessionId: string, checkpointId: string) => void
  lastVerification: VerificationSummary | undefined
  setLastVerification: (verification: VerificationSummary | undefined) => void
  projectMemory: string
  setProjectMemory: (memory: string) => void
  workspaceRules: string
  setWorkspaceRules: (rules: string) => void
  projectNotes: string
  setProjectNotes: (notes: string) => void
  earlierMessages: ChatMessage[]
  pinnedSummary: string
  parentSessionId?: string
  forkedFromMessageId?: string
  summarizeAndContinue: () => Promise<void>
  forkChat: () => Promise<void>
  forkFromMessage: (messageId: string) => Promise<void>

  // Tasks
  tasks: AgentTask[]
  addTask: (task: AgentTask) => void
  updateTask: (id: string, updates: Partial<AgentTask>) => void
  addStepToTask: (taskId: string, step: any) => void

  // Terminal
  terminalTabs: TerminalTab[]
  addTerminalTab: (tab: TerminalTab) => void
  removeTerminalTab: (id: string) => void
  activeTerminalTab: string | null
  setActiveTerminalTab: (id: string | null) => void
  terminalEntries: TerminalEntry[]
  addTerminalEntry: (entry: TerminalEntry) => void
  clearTerminal: () => void

  // Plan Mode
  planMode: boolean
  setPlanMode: (mode: boolean) => void

  // Stop Generation
  cancelRequested: boolean
  setCancelRequested: (value: boolean) => void
  stopGeneration: () => void

  // Sessions (persisted to userData/conversations by the main process)
  sessions: ChatSession[]
  currentSessionId: string | null
  /** Persona chosen for the current chat; '' follows the workspace or global default. */
  chatPersonaId: string
  setChatPersona: (personaId: string) => void
  saveSession: () => Promise<void>
  scheduleSessionSave: () => void
  flushSessionSave: () => Promise<void>
  loadSession: (id: string) => Promise<void>
  deleteSession: (id: string) => Promise<void>
  newChat: () => Promise<void>
  hydrateSessions: (records: unknown[], options?: { restoreLatest?: boolean }) => void
  renameSession: (id: string, title: string) => Promise<void>
  toggleSessionPin: (id: string) => Promise<void>
  reloadSessions: () => Promise<void>

  // Chat folders (#90)
  folders: ChatFolder[]
  foldersReadOnly: boolean
  foldersError: string
  loadFolders: () => Promise<void>
  createFolder: (name: string) => Promise<{ folder?: ChatFolder; error?: string }>
  renameFolder: (id: string, name: string) => Promise<{ error?: string }>
  deleteFolder: (id: string, mode: 'keep-chats' | 'delete-chats') => Promise<{ error?: string }>
  toggleFolderPin: (id: string) => Promise<void>
  moveSession: (id: string, folderId: string | null) => Promise<{ error?: string }>

  // Settings
  settings: Settings
  setSettings: (settings: Settings) => void
  getActiveProvider: () => ProviderConfig | undefined

  // Session Stats (token tracking)
  sessionStats: { inputTokens: number; outputTokens: number; estimatedCost: number; providerUsed: string; toolsExecuted: number }
  addTokens: (input: number, output: number) => void
  addToolExecution: (providerName: string) => void

  // File Edit History (for diff viewer)
  fileEditHistory: { path: string; before: string; after: string; timestamp: number }[]
  addFileEdit: (edit: { path: string; before: string; after: string }) => void
  removeFileEdit: (timestamp: number) => void
  clearEditHistory: () => void
}

export const useStore = create<AppState>((set, get) => ({
  // Workspace
  workspacePath: '',
  workspaceRoots: [],
  setWorkspaceRoots: (roots) => set({ workspaceRoots: roots }),
  workspaceCorrupt: false,
  workspaceCorruptMessage: '',
  setWorkspaceCorrupt: (corrupt, message = '') => set({ workspaceCorrupt: corrupt, workspaceCorruptMessage: message }),
  setWorkspacePath: (path) => set({ workspacePath: path, currentDirectory: path, projectMemory: '', workspaceRules: '', projectNotes: '' }),

  // Navigation
  activePanel: 'chat',
  setActivePanel: (panel) => set({ activePanel: panel }),
  advancedSettingsRequested: false,
  requestAdvancedSettings: (requested) => set({ advancedSettingsRequested: requested }),
  settingsPageRequested: null,
  requestSettingsPage: (page) => set({ settingsPageRequested: page }),

  // Command Palette
  showCommandPalette: false,
  paletteMode: 'commands',
  toggleCommandPalette: () => set((s) => (s.showCommandPalette ? { showCommandPalette: false } : { showCommandPalette: true, paletteMode: 'commands' })),
  openCommandPalette: (mode) => set({ showCommandPalette: true, paletteMode: mode }),
  setPaletteMode: (mode) => set({ paletteMode: mode }),
  setShowCommandPalette: (show) => set({ showCommandPalette: show }),
  recentFiles: [],
  recordRecentFile: (path) => {
    if (!path) return
    set((s) => ({ recentFiles: [path, ...s.recentFiles.filter((item) => item !== path)].slice(0, MAX_RECENT_FILES) }))
  },

  // Layout
  showTerminal: true,
  toggleTerminal: () => set((s) => ({ showTerminal: !s.showTerminal })),
  editorHeight: 60,
  setEditorHeight: (h) => set({ editorHeight: h }),

  // File Browser
  currentDirectory: '',
  setCurrentDirectory: (path) => set({ currentDirectory: path }),
  files: [],
  setFiles: (files) => set({ files }),
  selectedFile: null,
  setSelectedFile: (path) => {
    const state = get()
    const tab = path ? state.openTabs[path] : undefined
    set({
      selectedFile: path,
      // selectedFile always mirrors the focused pane.
      paneFiles: { ...state.paneFiles, [state.activePane]: path },
      fileContent: tab?.content ?? (path ? state.fileContent : ''),
    })
    if (path) state.recordRecentFile(path)
    state.scheduleSessionSave()
  },
  openFiles: [],
  openTabs: {},
  editorSplit: 'none',
  paneFiles: { primary: null, secondary: null },
  activePane: 'primary',
  splitEditor: (direction, path) => {
    const state = get()
    const focused = path !== undefined
      ? path
      : (state.activePane === 'primary' ? state.paneFiles.primary : state.paneFiles.secondary) ?? state.selectedFile
    const file = focused ?? state.openFiles[state.openFiles.length - 1] ?? null
    if (state.editorSplit !== 'none') {
      // Direction change keeps both panes; an explicit path moves the secondary pane.
      const secondary = path != null && file ? file : (state.paneFiles.secondary ?? file)
      const primary = state.paneFiles.primary ?? file
      set({
        editorSplit: direction,
        paneFiles: { primary, secondary },
        openFiles: secondary && !state.openFiles.includes(secondary) ? [...state.openFiles, secondary] : state.openFiles,
      })
      return
    }
    set({
      editorSplit: direction,
      paneFiles: { primary: state.paneFiles.primary ?? file, secondary: file },
      activePane: file ? 'secondary' : 'primary',
      selectedFile: file,
      fileContent: file ? (state.openTabs[file]?.content ?? state.fileContent) : '',
      openFiles: file && !state.openFiles.includes(file) ? [...state.openFiles, file] : state.openFiles,
    })
    if (file) state.recordRecentFile(file)
  },
  closeSplit: () => {
    const state = get()
    const primary = state.paneFiles.primary ?? state.paneFiles.secondary ?? state.selectedFile ?? null
    const tab = primary ? state.openTabs[primary] : undefined
    set({
      editorSplit: 'none',
      paneFiles: { primary, secondary: null },
      activePane: 'primary',
      selectedFile: primary,
      fileContent: tab?.content ?? (primary ? state.fileContent : ''),
    })
    if (primary) state.recordRecentFile(primary)
    state.scheduleSessionSave()
  },
  focusPane: (pane) => {
    const state = get()
    if (pane === 'secondary' && (state.editorSplit === 'none' || !state.paneFiles.secondary)) return
    const file = pane === 'primary' ? state.paneFiles.primary : state.paneFiles.secondary
    if (state.activePane === pane && state.selectedFile === file) return
    const tab = file ? state.openTabs[file] : undefined
    set({
      activePane: pane,
      selectedFile: file,
      fileContent: tab?.content ?? (file ? state.fileContent : ''),
    })
    if (file) state.recordRecentFile(file)
    state.scheduleSessionSave()
  },
  setPaneFile: (pane, path) => {
    const state = get()
    const openFiles = path && !state.openFiles.includes(path) ? [...state.openFiles, path] : state.openFiles
    const paneFiles = { ...state.paneFiles, [pane]: path }
    const focused = state.activePane === pane && (pane === 'primary' || state.editorSplit !== 'none')
    const tab = path ? state.openTabs[path] : undefined
    set({
      paneFiles,
      openFiles,
      ...(focused ? {
        selectedFile: path,
        fileContent: tab?.content ?? (path ? state.fileContent : ''),
      } : {}),
    })
    if (focused && path) state.recordRecentFile(path)
    state.scheduleSessionSave()
  },
  dirtyFiles: [],
  addOpenFile: (path) => {
    set((s) => ({ openFiles: s.openFiles.includes(path) ? s.openFiles : [...s.openFiles, path] }))
    if (path) get().recordRecentFile(path)
    get().scheduleSessionSave()
  },
  closeOpenFile: (path) => {
    set((s) => {
      const { [path]: _removed, ...openTabs } = s.openTabs
      const openFiles = s.openFiles.filter((f) => f !== path)
      const fallback = openFiles[openFiles.length - 1] || null
      let paneFiles = { ...s.paneFiles }
      if (paneFiles.primary === path) paneFiles.primary = fallback
      if (paneFiles.secondary === path) paneFiles.secondary = fallback
      let editorSplit = s.editorSplit
      let activePane = s.activePane
      if (editorSplit !== 'none' && paneFiles.secondary === null) {
        // Closing the last tab in the secondary pane collapses the split.
        editorSplit = 'none'
        activePane = 'primary'
      }
      if (editorSplit === 'none') {
        paneFiles = { primary: paneFiles.primary ?? paneFiles.secondary ?? fallback, secondary: null }
        activePane = 'primary'
      }
      const selectedFile = activePane === 'primary' ? paneFiles.primary : paneFiles.secondary
      const selectedTab = selectedFile ? openTabs[selectedFile] : undefined
      const dirtyFiles = collectDirtyFiles(openTabs, tabAltVersion)
      return {
        openFiles,
        openTabs,
        paneFiles,
        editorSplit,
        activePane,
        selectedFile,
        fileContent: selectedTab?.content ?? '',
        fileDirty: anyTabDirty(openTabs, tabAltVersion),
        dirtyFiles,
      }
    })
    get().scheduleSessionSave()
  },
  ensureOpenTab: (path, content) => {
    set((s) => {
      if (s.openTabs[path]) {
        const openFiles = s.openFiles.includes(path) ? s.openFiles : [...s.openFiles, path]
        return { openFiles }
      }
      const openTabs = { ...s.openTabs, [path]: createCleanTab(content) }
      const openFiles = s.openFiles.includes(path) ? s.openFiles : [...s.openFiles, path]
      const dirtyFiles = collectDirtyFiles(openTabs, tabAltVersion)
      return {
        openTabs,
        openFiles,
        fileContent: s.selectedFile === path || !s.selectedFile ? content : s.fileContent,
        fileDirty: anyTabDirty(openTabs, tabAltVersion),
        dirtyFiles,
      }
    })
    get().scheduleSessionSave()
  },
  applyTabEdit: (path, content) => {
    set((s) => {
      const previous = s.openTabs[path] || createCleanTab(content)
      const nextTab = applyEditToTab(previous, content)
      const openTabs = { ...s.openTabs, [path]: nextTab }
      const openFiles = s.openFiles.includes(path) ? s.openFiles : [...s.openFiles, path]
      const dirtyFiles = collectDirtyFiles(openTabs, tabAltVersion)
      return {
        openTabs,
        openFiles,
        fileContent: s.selectedFile === path ? content : s.fileContent,
        fileDirty: anyTabDirty(openTabs, tabAltVersion),
        dirtyFiles,
      }
    })
  },
  markTabSaved: (path, content, savedAltVersionId) => {
    set((s) => {
      const previous = s.openTabs[path]
      if (!previous) return {}
      const alt = savedAltVersionId !== undefined ? savedAltVersionId : tabAltVersion(path) ?? previous.savedAltVersionId
      const nextTab = markTabSavedState(previous, content ?? previous.content, alt)
      const openTabs = { ...s.openTabs, [path]: nextTab }
      const dirtyFiles = collectDirtyFiles(openTabs, tabAltVersion)
      return {
        openTabs,
        fileContent: s.selectedFile === path ? nextTab.content : s.fileContent,
        fileDirty: anyTabDirty(openTabs, tabAltVersion),
        dirtyFiles,
      }
    })
  },
  setTabSavedAltVersion: (path, savedAltVersionId) => {
    set((s) => {
      const previous = s.openTabs[path]
      if (!previous) return {}
      const openTabs = { ...s.openTabs, [path]: setSavedAltVersion(previous, savedAltVersionId) }
      const dirtyFiles = collectDirtyFiles(openTabs, tabAltVersion)
      return {
        openTabs,
        fileDirty: anyTabDirty(openTabs, tabAltVersion),
        dirtyFiles,
      }
    })
  },
  retargetOpenTab: (oldPath, newPath) => {
    set((s) => {
      const tab = s.openTabs[oldPath]
      if (!tab) return {}
      const { [oldPath]: _removed, ...rest } = s.openTabs
      const openTabs = { ...rest, [newPath]: tab }
      const openFiles = s.openFiles.map((path) => (path === oldPath ? newPath : path))
      const selectedFile = s.selectedFile === oldPath ? newPath : s.selectedFile
      const paneFiles = {
        primary: s.paneFiles.primary === oldPath ? newPath : s.paneFiles.primary,
        secondary: s.paneFiles.secondary === oldPath ? newPath : s.paneFiles.secondary,
      }
      const dirtyFiles = collectDirtyFiles(openTabs, tabAltVersion)
      return {
        openTabs,
        openFiles,
        paneFiles,
        selectedFile,
        fileContent: selectedFile === newPath ? tab.content : s.fileContent,
        fileDirty: anyTabDirty(openTabs, tabAltVersion),
        dirtyFiles,
      }
    })
    get().scheduleSessionSave()
  },
  getDirtyFiles: () => collectDirtyFiles(get().openTabs, tabAltVersion),
  fileContent: '',
  setFileContent: (content) => {
    const selected = get().selectedFile
    if (!selected) {
      set({ fileContent: content, fileDirty: false, dirtyFiles: collectDirtyFiles(get().openTabs, tabAltVersion) })
      return
    }
    set((s) => {
      const openTabs = { ...s.openTabs, [selected]: createCleanTab(content) }
      const openFiles = s.openFiles.includes(selected) ? s.openFiles : [...s.openFiles, selected]
      const dirtyFiles = collectDirtyFiles(openTabs, tabAltVersion)
      return {
        openTabs,
        openFiles,
        fileContent: content,
        fileDirty: anyTabDirty(openTabs, tabAltVersion),
        dirtyFiles,
      }
    })
  },
  fileDirty: false,
  setFileDirty: (dirty) => {
    const selected = get().selectedFile
    if (!selected) {
      set({ fileDirty: dirty })
      return
    }
    set((s) => {
      const previous = s.openTabs[selected] || createCleanTab(s.fileContent)
      const nextTab = dirty ? markTabDirty(previous) : markTabSavedState(previous)
      const openTabs = { ...s.openTabs, [selected]: nextTab }
      const dirtyFiles = collectDirtyFiles(openTabs, tabAltVersion)
      return {
        openTabs,
        fileDirty: anyTabDirty(openTabs, tabAltVersion),
        dirtyFiles,
      }
    })
  },
  expandedDirs: new Set<string>(),
  toggleDir: (path) =>
    set((s) => {
      const next = new Set(s.expandedDirs)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return { expandedDirs: next }
    }),

  // All files
  allFiles: [],
  setAllFiles: (files) => set({ allFiles: files }),
  repoIndexStatus: { state: 'idle', root: '', files: 0 },
  setRepoIndexStatus: (status) => set({ repoIndexStatus: status }),

  // Search results
  searchResults: null,
  setSearchResults: (results) => set({ searchResults: results }),

  // Git
  refreshGit: async () => { const s = get(); if (!s.workspacePath) return; const status = await window.api.gitStatus(s.workspacePath); if (!('error' in status)) s.setGitStatus(status as any); },
  gitStatus: null,
  setGitStatus: (status) => set({ gitStatus: status }),
  gitLog: [],
  setGitLog: (log) => set({ gitLog: log }),
  gitDiff: '',
  setGitDiff: (diff) => set({ gitDiff: diff }),
  isRepo: false,
  setIsRepo: (val) => set({ isRepo: val }),
  gitBranches: null,
  setGitBranches: (info) => set({ gitBranches: info }),

  // Chat
  messages: [],
  branches: [],
  activeBranchId: null,
  addMessage: (msg) => {
    set((s) => {
      const messages = [...s.messages, msg]
      return {
        messages,
        branches: branchesWithActive({ ...s, messages }),
        activeBranchId: s.activeBranchId || s.branches[s.branches.length - 1]?.id || 'main',
        currentSessionId: s.currentSessionId || newSessionId(),
      }
    })
    get().scheduleSessionSave()
  },
  updateMessage: (id, updates) => {
    set((s) => {
      const messages = s.messages.map((m) => (m.id === id ? { ...m, ...updates } : m))
      return { messages, branches: branchesWithActive({ ...s, messages }) }
    })
    get().scheduleSessionSave()
  },
  /** Starts a fresh chat. The previous conversation stays in history. */
  clearMessages: () => { void get().newChat() },
  chatLoading: false,
  setChatLoading: (loading) => set({ chatLoading: loading }),
  streamingContent: '',
  setStreamingContent: (content) => set({ streamingContent: content }),
  appendStreamingContent: (token) =>
    set((s) => ({ streamingContent: s.streamingContent + token })),

  // Tool calls
  toolResults: new Map(),
  setToolResult: (id, result) =>
    set((s) => {
      const next = new Map(s.toolResults)
      next.set(id, result)
      return { toolResults: next }
    }),
  toolExecutions: [],
  recordToolExecution: (run) => {
    set((s) => ({ toolExecutions: [...s.toolExecutions, run].slice(-100) }))
    get().scheduleSessionSave()
  },
  latestCheckpoint: undefined,
  checkpoints: [],
  setLatestCheckpoint: (checkpoint) => {
    set((s) => ({
      latestCheckpoint: checkpoint,
      checkpoints: checkpoint
        ? [checkpoint, ...s.checkpoints.filter((item) => item.id !== checkpoint.id)].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20)
        : [],
    }))
    get().scheduleSessionSave()
  },
  recordCheckpoint: (checkpoint) => {
    const latest = get().latestCheckpoint
    if (!latest || latest.id === checkpoint.id || checkpoint.createdAt >= latest.createdAt) {
      get().setLatestCheckpoint(checkpoint)
      return
    }
    set((s) => ({
      checkpoints: [checkpoint, ...s.checkpoints.filter((item) => item.id !== checkpoint.id)].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20),
    }))
    get().scheduleSessionSave()
  },
  clearRestoredCheckpoint: (sessionId, checkpointId) => {
    set((s) => ({
      sessions: s.sessions.map((session) => session.id === sessionId && session.resume?.checkpoint?.id === checkpointId
        ? { ...session, resume: { ...session.resume, checkpoint: undefined } }
        : session),
      ...(s.currentSessionId === sessionId && s.latestCheckpoint?.id === checkpointId
        ? { latestCheckpoint: undefined, checkpoints: s.checkpoints.filter((item) => item.id !== checkpointId) }
        : {}),
    }))
    get().scheduleSessionSave()
  },
  lastVerification: undefined,
  setLastVerification: (verification) => { set({ lastVerification: verification }); get().scheduleSessionSave() },
  projectMemory: '',
  setProjectMemory: (memory) => { set({ projectMemory: memory }); get().scheduleSessionSave() },
  workspaceRules: '',
  setWorkspaceRules: (rules) => set({ workspaceRules: rules.slice(0, 12_000) }),
  projectNotes: '',
  setProjectNotes: (notes) => set({ projectNotes: notes.slice(0, 12_000) }),
  earlierMessages: [],
  pinnedSummary: '',
  parentSessionId: undefined,
  forkedFromMessageId: undefined,
  summarizeAndContinue: async () => {
    const state = get()
    if (state.messages.length <= 6) return
    const compacted = compactConversation(state.messages, state.settings.goal, state.projectNotes, 6)
    const messages = [summaryMessage(compacted.summary), ...compacted.recent]
    set({ messages, branches: branchesWithActive({ ...state, messages }), earlierMessages: compacted.earlier, pinnedSummary: compacted.summary })
    await get().saveSession()
  },
  forkChat: async () => {
    const state = get()
    await state.flushSessionSave()
    const source = get()
    const summary = source.pinnedSummary || summarizeMessages(source.messages, source.settings.goal, source.projectNotes)
    const recent = source.messages.slice(-6)
    const parent = source.currentSessionId || undefined
    const id = newSessionId()
    const nextMessages = [summaryMessage(summary), ...recent]
    set({ currentSessionId: id, messages: nextMessages, branches: [{ id: 'main', label: 'Main', createdAt: Date.now(), messages: nextMessages }], activeBranchId: 'main', earlierMessages: source.messages.slice(0, -6), pinnedSummary: summary, parentSessionId: parent, forkedFromMessageId: undefined, tasks: [], toolExecutions: [], latestCheckpoint: undefined, checkpoints: [], lastVerification: undefined })
    await get().saveSession()
  },
  forkFromMessage: async (messageId) => {
    const state = get()
    const index = state.messages.findIndex((message) => message.id === messageId)
    if (index < 0) return
    await state.flushSessionSave()
    const source = get()
    const selected = source.messages.slice(0, index + 1)
    const summary = summarizeMessages(selected, source.settings.goal, source.projectNotes)
    const recent = selected.slice(-6)
    const nextMessages = [summaryMessage(summary), ...recent]
    set({ currentSessionId: newSessionId(), messages: nextMessages, branches: [{ id: 'main', label: 'Main', createdAt: Date.now(), messages: nextMessages }], activeBranchId: 'main', earlierMessages: selected.slice(0, -6), pinnedSummary: summary, parentSessionId: source.currentSessionId || undefined, forkedFromMessageId: messageId, tasks: [], toolExecutions: [], latestCheckpoint: undefined, checkpoints: [], lastVerification: undefined })
    await get().saveSession()
  },
  editCommittedMessage: (messageId, content) => {
    const state = get()
    const index = state.messages.findIndex((message) => message.id === messageId)
    if (index < 0) return null
    const target = state.messages[index]
    if (target.role !== 'user') return null
    const clean = content.trim()
    if (!clean) return null
    const parentBranches = branchesWithActive(state)
    const parentId = state.activeBranchId || parentBranches[parentBranches.length - 1]?.id || 'main'
    const messages = [...state.messages.slice(0, index), { ...target, content: clean }]
    const branch: ChatBranch = {
      id: newBranchId(),
      label: `Edit: ${clean.split('\n')[0].slice(0, 40)}`,
      parentBranchId: parentId,
      forkedFromMessageId: messageId,
      createdAt: Date.now(),
      messages,
    }
    set({ branches: [...parentBranches, branch], activeBranchId: branch.id, messages, streamingContent: '' })
    get().scheduleSessionSave()
    return { text: clean, userContent: clean, userMessageId: target.id }
  },
  regenerateReply: (messageId) => {
    const state = get()
    const index = state.messages.findIndex((message) => message.id === messageId)
    if (index < 0) return null
    if (state.messages[index].role !== 'assistant') return null
    let userIndex = index - 1
    while (userIndex >= 0 && state.messages[userIndex].role !== 'user') userIndex--
    if (userIndex < 0) return null
    const userMessage = state.messages[userIndex]
    const text = stripContextHint(userMessage.content)
    if (!text) return null
    const parentBranches = branchesWithActive(state)
    const parentId = state.activeBranchId || parentBranches[parentBranches.length - 1]?.id || 'main'
    const messages = state.messages.slice(0, userIndex + 1)
    const branch: ChatBranch = {
      id: newBranchId(),
      label: `Regenerate: ${text.split('\n')[0].slice(0, 40)}`,
      parentBranchId: parentId,
      forkedFromMessageId: messageId,
      createdAt: Date.now(),
      messages,
    }
    set({ branches: [...parentBranches, branch], activeBranchId: branch.id, messages, streamingContent: '' })
    get().scheduleSessionSave()
    return { text, userContent: userMessage.content, userMessageId: userMessage.id }
  },
  switchBranch: (branchId) => {
    const state = get()
    const target = state.branches.find((branch) => branch.id === branchId)
    if (!target || state.activeBranchId === branchId) return
    if (state.chatLoading) state.stopGeneration()
    const branches = branchesWithActive(state)
    const next = branches.find((branch) => branch.id === branchId) || target
    set({ branches, activeBranchId: branchId, messages: next.messages, streamingContent: '' })
    get().scheduleSessionSave()
  },

  // Tasks
  tasks: [],
  addTask: (task) => { set((s) => ({ tasks: [...s.tasks, task] })); get().scheduleSessionSave() },
  updateTask: (id, updates) => {
    set((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...updates } : t)) }))
    get().scheduleSessionSave()
  },
  addStepToTask: (taskId, step) => {
    set((s) => ({
      tasks: s.tasks.map((t) =>
        t.id === taskId ? { ...t, steps: [...t.steps, step] } : t
      ),
    }))
    get().scheduleSessionSave()
  },

  // Terminal
  terminalTabs: [{ id: 'term-1', name: 'Terminal 1', cwd: '' }],
  addTerminalTab: (tab) => {
    set((s) => ({ terminalTabs: [...s.terminalTabs, tab], activeTerminalTab: tab.id }))
    get().scheduleSessionSave()
  },
  removeTerminalTab: (id) => {
    set((s) => {
      const remaining = s.terminalTabs.filter((t) => t.id !== id)
      return {
        terminalTabs: remaining,
        activeTerminalTab: remaining.length > 0
          ? (s.activeTerminalTab === id ? remaining[0].id : s.activeTerminalTab)
          : null,
      }
    })
    get().scheduleSessionSave()
  },
  activeTerminalTab: 'term-1',
  setActiveTerminalTab: (id) => set({ activeTerminalTab: id }),

  terminalEntries: [],
  addTerminalEntry: (entry) => {
    set((s) => ({ terminalEntries: [...s.terminalEntries, entry].slice(-200) }))
    get().scheduleSessionSave()
  },
  clearTerminal: () => set({ terminalEntries: [] }),

  // Plan Mode
  planMode: false,
  setPlanMode: (mode) => set({ planMode: mode }),

  // Stop Generation
  cancelRequested: false,
  setCancelRequested: (value) => set({ cancelRequested: value }),
  stopGeneration: () => {
    set({ cancelRequested: true, chatLoading: false, streamingContent: '' })
    window.api.cancelAgentActivity()
    Promise.resolve()
      .then(() => window.api.aiCancel())
      .catch(() => {})
  },

  // Sessions
  sessions: [],
  currentSessionId: null,
  chatPersonaId: '',
  setChatPersona: (personaId) => {
    const clean = typeof personaId === 'string' ? personaId.trim().slice(0, 80) : ''
    set({ chatPersonaId: clean === PERSONA_OFF_ID ? PERSONA_OFF_ID : clean })
    if (get().messages.length > 0) get().scheduleSessionSave()
  },
  saveSession: async () => {
    if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null }
    const state = get()
    const { messages, sessions, folders } = state
    if (!isPersistable(messages)) return
    const id = state.currentSessionId || newSessionId()
    const existing = sessions.find((s) => s.id === id)
    const now = Date.now()
    const activeProvider = state.settings.providers.find((provider) => provider.id === state.settings.activeProvider)
    const summary = buildConversationSummary(messages)
    const branches = branchesWithActive(state)
    const activeBranchId = state.activeBranchId || branches[branches.length - 1]?.id || 'main'
    const session: ChatSession = {
      id,
      title: existing?.title || sessionTitle(messages),
      createdAt: existing?.createdAt ?? messages[0]?.timestamp ?? now,
      updatedAt: now,
      messages,
      branches,
      activeBranchId,
      earlierMessages: state.earlierMessages,
      pinnedSummary: state.pinnedSummary || undefined,
      parentSessionId: state.parentSessionId,
      forkedFromMessageId: state.forkedFromMessageId,
      personaId: state.chatPersonaId || undefined,
      pinned: existing?.pinned,
      pinnedAt: existing?.pinnedAt,
      folderId: existing?.folderId && folders.some((folder) => folder.id === existing.folderId) ? existing.folderId : null,
      summary,
      resume: {
        workspacePath: state.workspacePath || undefined,
        selectedFile: state.selectedFile,
        openFiles: state.openFiles.slice(-30),
        tasks: state.tasks.slice(-20).map((task) => ({ ...task, steps: task.steps.slice(-60) })),
        terminalTabs: state.terminalTabs.slice(-10),
        terminalEntries: state.terminalEntries.slice(-100),
        toolExecutions: state.toolExecutions.slice(-100),
        providerId: state.settings.activeProvider,
        model: activeProvider?.model,
        checklistState: { setupChecklistDismissed: state.settings.setupChecklistDismissed },
        projectMemory: state.projectMemory.slice(0, 12_000),
        conversationSummary: summary,
        pinnedSummary: state.pinnedSummary || undefined,
        parentSessionId: state.parentSessionId,
        forkedFromMessageId: state.forkedFromMessageId,
        checkpoint: state.latestCheckpoint,
        lastVerification: state.lastVerification,
        git: state.gitStatus ? {
          branch: state.gitStatus.branch,
          dirty: !state.gitStatus.isClean,
        } : undefined,
        usage: state.sessionStats,
      },
    }
    set({
      sessions: sortSessions([session, ...sessions.filter((s) => s.id !== id)])
        .slice(0, MAX_SESSIONS_IN_MEMORY),
      currentSessionId: id,
      branches,
      activeBranchId,
    })
    try {
      const result = await window.api.saveConversation({
        id,
        title: session.title,
        createdAt: session.createdAt,
        messages: toStoredMessages(messages),
        branches: branches.map((branch) => ({
          id: branch.id,
          label: branch.label,
          parentBranchId: branch.parentBranchId,
          forkedFromMessageId: branch.forkedFromMessageId,
          createdAt: branch.createdAt,
          messages: toStoredMessages(branch.messages),
        })),
        activeBranchId,
        earlierMessages: toStoredMessages(state.earlierMessages),
        pinnedSummary: session.pinnedSummary,
        parentSessionId: session.parentSessionId,
        forkedFromMessageId: session.forkedFromMessageId,
        personaId: session.personaId,
        pinned: session.pinned,
        pinnedAt: session.pinnedAt,
        folderId: session.folderId ?? null,
        summary: session.summary,
        resume: session.resume as unknown as Record<string, unknown>,
      })
      if (result && 'error' in result) console.warn(`Failed to save chat history: ${result.error}`)
    } catch (err: any) {
      console.warn(`Failed to save chat history: ${err?.message || err}`)
    }
  },
  scheduleSessionSave: () => {
    if (autosaveTimer) clearTimeout(autosaveTimer)
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null
      trackAutosave(get().saveSession())
    }, AUTOSAVE_DELAY_MS)
  },
  flushSessionSave: async () => {
    if (autosaveTimer) {
      clearTimeout(autosaveTimer)
      autosaveTimer = null
      trackAutosave(get().saveSession())
    }
    if (autosaveInFlight) await autosaveInFlight
  },
  loadSession: async (id) => {
    if (get().chatLoading) get().stopGeneration()
    await get().flushSessionSave()
    const session = get().sessions.find((s) => s.id === id)
    if (session) {
      const resume = session.resume
      const restored = restoreBranches(session.messages, session.branches, session.activeBranchId)
      set({
        messages: restored.messages,
        branches: restored.branches,
        activeBranchId: restored.activeBranchId,
        earlierMessages: session.earlierMessages || [],
        pinnedSummary: session.pinnedSummary || resume?.pinnedSummary || '',
        parentSessionId: session.parentSessionId || resume?.parentSessionId,
        forkedFromMessageId: session.forkedFromMessageId || resume?.forkedFromMessageId,
        currentSessionId: id,
        streamingContent: '',
        chatPersonaId: session.personaId || '',
        ...(resume?.workspacePath ? { workspacePath: resume.workspacePath, currentDirectory: resume.workspacePath } : {}),
        selectedFile: resume?.selectedFile ?? null,
        openFiles: resume?.openFiles || [],
        tasks: resume?.tasks || [],
        terminalTabs: resume?.terminalTabs?.length ? resume.terminalTabs : [{ id: 'term-1', name: 'Terminal 1', cwd: resume?.workspacePath || '' }],
        activeTerminalTab: resume?.terminalTabs?.[0]?.id || 'term-1',
        terminalEntries: resume?.terminalEntries || [],
        toolExecutions: resume?.toolExecutions || [],
        projectMemory: resume?.projectMemory || '',
        latestCheckpoint: resume?.checkpoint,
        checkpoints: resume?.checkpoint ? [resume.checkpoint] : [],
        lastVerification: resume?.lastVerification,
        sessionStats: resume?.usage || { inputTokens: 0, outputTokens: 0, estimatedCost: 0, providerUsed: '', toolsExecuted: 0 },
        settings: {
          ...get().settings,
          ...(resume?.checklistState?.setupChecklistDismissed !== undefined
            ? { setupChecklistDismissed: resume.checklistState.setupChecklistDismissed }
            : {}),
        },
      })
      set((state) => ({ sessions: state.sessions.map((candidate) => candidate.id === id ? { ...candidate, recovered: true } : candidate) }))
      if (resume?.workspacePath || resume?.providerId || resume?.checklistState) {
        const currentSettings = get().settings
        const nextSettings = {
          ...currentSettings,
          workspacePath: resume.workspacePath || currentSettings.workspacePath,
          ...(resume.providerId ? { activeProvider: resume.providerId } : {}),
          ...(resume.checklistState?.setupChecklistDismissed !== undefined
            ? { setupChecklistDismissed: resume.checklistState.setupChecklistDismissed }
            : {}),
          providers: currentSettings.providers.map((provider) => (
            provider.id === resume.providerId && resume.model ? { ...provider, model: resume.model } : provider
          )),
        }
        set({ settings: nextSettings })
        void window.api.saveSettings(nextSettings)
        if (resume.workspacePath) void window.api.walkDirectory(resume.workspacePath).then((files) => set({ allFiles: files }))
      }
    }
  },
  deleteSession: async (id) => {
    const wasCurrent = get().currentSessionId === id
    if (wasCurrent && get().chatLoading) get().stopGeneration()
    if (wasCurrent && autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null }
    set((s) => ({
      sessions: s.sessions.filter((x) => x.id !== id),
      ...(wasCurrent ? { messages: [], currentSessionId: null, streamingContent: '', branches: [], activeBranchId: null, chatPersonaId: '' } : {}),
    }))
    try {
      const result = await window.api.deleteConversation(id)
      if (result && 'error' in result) console.warn(`Failed to delete chat history: ${result.error}`)
    } catch (err: any) {
      console.warn(`Failed to delete chat history: ${err?.message || err}`)
    }
  },
  newChat: async () => {
    if (get().chatLoading) get().stopGeneration()
    await get().flushSessionSave()
    set({
      messages: [], currentSessionId: null, chatPersonaId: '', streamingContent: '', tasks: [], toolExecutions: [],
      branches: [], activeBranchId: null,
      latestCheckpoint: undefined, checkpoints: [], lastVerification: undefined,
      sessionStats: { inputTokens: 0, outputTokens: 0, estimatedCost: 0, providerUsed: '', toolsExecuted: 0 },
      earlierMessages: [], pinnedSummary: '', parentSessionId: undefined, forkedFromMessageId: undefined,
    })
  },
  hydrateSessions: (records, options) => {
    const sessions: ChatSession[] = []
    for (const r of Array.isArray(records) ? records : []) {
      const rec = r as Partial<ChatSession> | null
      if (!rec || typeof rec.id !== 'string' || !Array.isArray(rec.messages) || rec.messages.length === 0) continue
      const updatedAt = typeof rec.updatedAt === 'number' ? rec.updatedAt : Date.now()
      sessions.push({
        id: rec.id,
        title: typeof rec.title === 'string' && rec.title ? rec.title : sessionTitle(rec.messages),
        createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : updatedAt,
        updatedAt,
        messages: rec.messages,
        branches: Array.isArray(rec.branches)
          ? rec.branches.filter((branch): branch is ChatBranch => Boolean(branch) && typeof branch.id === 'string' && Array.isArray(branch.messages))
          : undefined,
        activeBranchId: typeof rec.activeBranchId === 'string' ? rec.activeBranchId : undefined,
        earlierMessages: Array.isArray(rec.earlierMessages) ? rec.earlierMessages : [],
        pinnedSummary: typeof rec.pinnedSummary === 'string' ? rec.pinnedSummary : '',
        parentSessionId: typeof rec.parentSessionId === 'string' ? rec.parentSessionId : undefined,
        forkedFromMessageId: typeof rec.forkedFromMessageId === 'string' ? rec.forkedFromMessageId : undefined,
        personaId: typeof rec.personaId === 'string' && rec.personaId ? rec.personaId : undefined,
        pinned: rec.pinned === true,
        pinnedAt: typeof rec.pinnedAt === 'number' ? rec.pinnedAt : undefined,
        folderId: typeof rec.folderId === 'string' && rec.folderId ? rec.folderId : null,
        recovered: false,
        summary: typeof rec.summary === 'string' ? rec.summary : undefined,
        resume: rec.resume && typeof rec.resume === 'object' ? rec.resume : undefined,
      })
    }
    const sorted = sortSessions(sessions)
    sessions.length = 0
    sessions.push(...sorted)
    const { messages } = get()
    const restore = options?.restoreLatest && messages.length === 0 ? sessions[0] : undefined
    const resume = restore?.resume
    const restored = restore ? restoreBranches(restore.messages, restore.branches, restore.activeBranchId) : undefined
    const currentSettings = get().settings
    const restoredSettings = resume && (resume.workspacePath || resume.providerId || resume.checklistState) ? {
      ...currentSettings,
      workspacePath: resume.workspacePath || currentSettings.workspacePath,
      ...(resume.providerId ? { activeProvider: resume.providerId } : {}),
      ...(resume.checklistState?.setupChecklistDismissed !== undefined
        ? { setupChecklistDismissed: resume.checklistState.setupChecklistDismissed }
        : {}),
      providers: currentSettings.providers.map((provider) => (
        provider.id === resume.providerId && resume.model ? { ...provider, model: resume.model } : provider
      )),
    } : currentSettings
    set({
      sessions: sessions.slice(0, MAX_SESSIONS_IN_MEMORY),
      ...(restore && restored ? {
        messages: restored.messages,
        branches: restored.branches,
        activeBranchId: restored.activeBranchId,
        currentSessionId: restore.id,
        chatPersonaId: restore.personaId || '',
        ...(resume?.workspacePath ? { workspacePath: resume.workspacePath, currentDirectory: resume.workspacePath } : {}),
        tasks: resume?.tasks || [],
        terminalTabs: resume?.terminalTabs?.length ? resume.terminalTabs : [{ id: 'term-1', name: 'Terminal 1', cwd: resume?.workspacePath || '' }],
        activeTerminalTab: resume?.terminalTabs?.[0]?.id || 'term-1',
        terminalEntries: resume?.terminalEntries || [],
        toolExecutions: resume?.toolExecutions || [],
        selectedFile: resume?.selectedFile ?? null,
        openFiles: resume?.openFiles || [],
        projectMemory: resume?.projectMemory || '',
        earlierMessages: restore.earlierMessages || [],
        pinnedSummary: restore.pinnedSummary || resume?.pinnedSummary || '',
        parentSessionId: restore.parentSessionId || resume?.parentSessionId,
        forkedFromMessageId: restore.forkedFromMessageId || resume?.forkedFromMessageId,
        latestCheckpoint: resume?.checkpoint,
        checkpoints: resume?.checkpoint ? [resume.checkpoint] : [],
        lastVerification: resume?.lastVerification,
        sessionStats: resume?.usage || { inputTokens: 0, outputTokens: 0, estimatedCost: 0, providerUsed: '', toolsExecuted: 0 },
       settings: restoredSettings,
      } : {}),
    })
    if (restore) set((state) => ({ sessions: state.sessions.map((session) => session.id === restore.id ? { ...session, recovered: true } : session) }))
    if (restore && resume && (resume.workspacePath || resume.providerId || resume.checklistState)) {
      void window.api.saveSettings(restoredSettings)
      if (resume.workspacePath) void window.api.walkDirectory(resume.workspacePath).then((files) => set({ allFiles: files }))
    }
  },
  renameSession: async (id, title) => {
    const clean = title.trim().slice(0, 80)
    if (!clean) return
    set((s) => ({ sessions: s.sessions.map((session) => session.id === id ? { ...session, title: clean } : session) }))
    const result = await window.api.updateConversation(id, { title: clean })
    if (result && 'error' in result) console.warn(`Failed to rename chat: ${result.error}`)
  },
  toggleSessionPin: async (id) => {
    const session = get().sessions.find((candidate) => candidate.id === id)
    if (!session) return
    const pinned = !session.pinned
    const pinnedAt = pinned ? Date.now() : undefined
    set((s) => ({
      sessions: sortSessions(s.sessions.map((candidate) => candidate.id === id ? { ...candidate, pinned, pinnedAt } : candidate)),
    }))
    const result = await window.api.pinConversation(id, pinned)
    if (result && 'error' in result) {
      set((s) => ({ sessions: sortSessions(s.sessions.map((candidate) => candidate.id === id ? { ...candidate, pinned: !pinned, pinnedAt: session.pinnedAt } : candidate)) }))
      console.warn(`Failed to pin chat: ${result.error}`)
    }
  },
  reloadSessions: async () => {
    const [records, folders] = await Promise.all([
      window.api.listConversations(),
      window.api.listConversationFolders?.().catch(() => null),
    ])
    if (Array.isArray(records)) get().hydrateSessions(records)
    if (folders && !('error' in folders)) set({ folders: sortFolders(folders.folders || []), foldersReadOnly: folders.readOnly === true, foldersError: folders.error || '' })
  },

  // Chat folders (#90)
  folders: [],
  foldersReadOnly: false,
  foldersError: '',
  loadFolders: async () => {
    try {
      const state = await window.api.listConversationFolders?.()
      if (!state) return
      if ('error' in state) {
        set({ folders: [], foldersReadOnly: true, foldersError: state.error || 'The folder store could not be loaded.' })
        return
      }
      set({
        folders: sortFolders(Array.isArray(state.folders) ? state.folders : []),
        foldersReadOnly: state.readOnly === true,
        foldersError: state.error || '',
      })
    } catch (err: any) {
      set({ foldersReadOnly: true, foldersError: err?.message || 'The folder store could not be loaded.' })
    }
  },
  createFolder: async (name) => {
    const result = await window.api.createConversationFolder({ name })
    if (!result || 'error' in result) return { error: result?.error || 'Could not create the folder.' }
    set((s) => ({ folders: sortFolders([...s.folders.filter((folder) => folder.id !== result.folder.id), result.folder]) }))
    return { folder: result.folder }
  },
  renameFolder: async (id, name) => {
    const result = await window.api.renameConversationFolder(id, name)
    if (!result || 'error' in result) return { error: result?.error || 'Could not rename the folder.' }
    set((s) => ({ folders: sortFolders(s.folders.map((folder) => folder.id === id ? result.folder : folder)) }))
    return {}
  },
  deleteFolder: async (id, mode) => {
    const result = await window.api.deleteConversationFolder(id, mode)
    if (!result || 'error' in result) return { error: result?.error || 'Could not delete the folder.' }
    const removed = new Set(result.conversationIds || [])
    set((s) => ({
      folders: s.folders.filter((folder) => folder.id !== id),
      sessions: mode === 'delete-chats'
        ? s.sessions.filter((session) => !removed.has(session.id))
        : s.sessions.map((session) => (session.folderId === id ? { ...session, folderId: null } : session)),
      ...(mode === 'delete-chats' && s.currentSessionId && removed.has(s.currentSessionId)
        ? { currentSessionId: null, messages: [], branches: [], activeBranchId: null, chatPersonaId: '' }
        : {}),
    }))
    return {}
  },
  toggleFolderPin: async (id) => {
    const folder = get().folders.find((candidate) => candidate.id === id)
    if (!folder) return
    const pinned = !folder.pinned
    set((s) => ({ folders: sortFolders(s.folders.map((candidate) => candidate.id === id ? { ...candidate, pinned } : candidate)) }))
    const result = await window.api.pinConversationFolder(id, pinned)
    if (result && 'error' in result) console.warn(`Failed to pin folder: ${result.error}`)
  },
  moveSession: async (id, folderId) => {
    const session = get().sessions.find((candidate) => candidate.id === id)
    if (!session) return { error: 'Chat not found.' }
    if ((session.folderId || null) === (folderId || null)) return {}
    const previous = session.folderId ?? null
    set((s) => ({ sessions: s.sessions.map((candidate) => candidate.id === id ? { ...candidate, folderId } : candidate) }))
    const result = await window.api.moveConversation(id, folderId)
    if (result && 'error' in result) {
      set((s) => ({ sessions: s.sessions.map((candidate) => candidate.id === id ? { ...candidate, folderId: previous } : candidate) }))
      return { error: result.error }
    }
    return {}
  },

  // Settings
  settings: {
    ...normalizeDataToolSettings(),
    providers: [],
    activeProvider: 'groq',
    workspacePath: '',
    taskRouting: {
      coding: ['nvidia', 'mistral', 'gemini', 'groq', 'ollama'],
      analysis: ['gemini', 'mistral', 'nvidia', 'groq', 'ollama'],
      documentation: ['mistral', 'gemini', 'groq', 'ollama', 'nvidia'],
      quick: ['groq', 'gemini', 'ollama', 'mistral', 'nvidia'],
    },
    restrictedCommandMode: false,
    commandAllowlist: [],
    neverRunCommands: [],
    browserToolEnabled: false,
    setupChecklistDismissed: false,
    autocompleteEnabled: false,
    inlineSuggestionsEnabled: false,
    inlineSuggestionsAllowRemote: false,
    selectionEditEnabled: false,
    selectionEditAllowRemote: false,
    indexingEnabled: false,
    responseEffort: 'medium',
    strictGrounding: false,
    personas: [],
    activePersonaId: '',
    workspacePersonas: {},
    theme: 'pit-brand',
    telemetryEnabled: false,
    updateChannel: 'stable',
  },
  setSettings: (settings) => set({ settings }),
  getActiveProvider: () => {
    const { settings } = get()
    return settings.providers.find((p) => p.id === settings.activeProvider)
  },

  // Session Stats
  sessionStats: { inputTokens: 0, outputTokens: 0, estimatedCost: 0, providerUsed: '', toolsExecuted: 0 },
  addTokens: (input, output) => set((s) => {
    const provider = s.settings.providers.find(p => p.id === s.settings.activeProvider)
    const cost = estimateCost(normalizePricingTable(s.settings.pricingTable), s.settings.activeProvider, provider?.model, input, output)
    return {
      sessionStats: {
        ...s.sessionStats,
        inputTokens: s.sessionStats.inputTokens + input,
        outputTokens: s.sessionStats.outputTokens + output,
        estimatedCost: s.sessionStats.estimatedCost + cost,
        providerUsed: provider?.name || s.settings.activeProvider,
      },
    }
  }),
  addToolExecution: (providerName) => set((s) => ({
    sessionStats: { ...s.sessionStats, toolsExecuted: s.sessionStats.toolsExecuted + 1, providerUsed: providerName },
  })),

  // File Edit History
  fileEditHistory: [],
  addFileEdit: (edit) => set((s) => ({
    fileEditHistory: [...s.fileEditHistory.slice(-20), { ...edit, timestamp: Date.now() }],
  })),
  removeFileEdit: (timestamp) => set((s) => ({
    fileEditHistory: s.fileEditHistory.filter((edit) => edit.timestamp !== timestamp),
  })),
  clearEditHistory: () => set({ fileEditHistory: [] }),
}))
