/**
 * @author Virender Dhiman
 * @year 2025
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
import '@testing-library/jest-dom'
import { beforeEach, vi } from 'vitest'
import { getSetupCatalog } from '../lib/prerequisiteSetup'

// Mock window.api for all DOM tests (node-environment tests have no window)
if (typeof window !== 'undefined') Object.defineProperty(window, 'api', {
  value: {
    windowRole: 'main',
    openIdeWindow: vi.fn().mockResolvedValue({ opened: true, created: true }),
    focusMainWindow: vi.fn().mockResolvedValue({ success: true }),
    getSharedState: vi.fn().mockResolvedValue(null),
    publishSharedState: vi.fn(),
    onSharedState: vi.fn(() => () => {}),
    onEditorFlushDirty: vi.fn(() => () => {}),
    ackEditorFlushDirty: vi.fn(),
    onWorkspaceTrustRejected: vi.fn(() => () => {}),
    openDirectory: vi.fn(),
    workspaceGet: vi.fn().mockResolvedValue({ workspace: null, corrupt: false }),
    workspaceAddRoot: vi.fn().mockResolvedValue({ cancelled: true }),
    workspaceRemoveRoot: vi.fn().mockResolvedValue({ error: 'not found' }),
    onWorkspaceChanged: vi.fn(() => () => {}),
  pickContext: vi.fn(),
    readDirectory: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    getParentPath: vi.fn(),
    createFile: vi.fn(),
    createDirectory: vi.fn(),
    deleteFile: vi.fn(),
    rename: vi.fn(),
    walkDirectory: vi.fn().mockResolvedValue([]),
    workspaceSearch: vi.fn().mockResolvedValue({ matches: [], truncated: false, skipped: [], fingerprints: {}, filesSearched: 0 }),
    workspaceSearchCancel: vi.fn().mockResolvedValue({ success: true }),
    gitStatus: vi.fn(),
    gitDiff: vi.fn(),
    gitDiffStaged: vi.fn(),
    gitApplyPatch: vi.fn(),
    gitCommit: vi.fn(),
    gitCommitStaged: vi.fn(),
    gitPush: vi.fn(),
    gitPull: vi.fn(),
    gitInit: vi.fn(),
    gitLog: vi.fn(),
    gitFileLog: vi.fn().mockResolvedValue([]),
    gitIsRepo: vi.fn(),
    gitBranches: vi.fn(),
    gitCreateBranch: vi.fn(),
    gitSwitchBranch: vi.fn(),
    gitDeleteBranch: vi.fn(),
    gitStash: vi.fn(),
    gitStashPop: vi.fn(),
    gitStage: vi.fn(),
    gitUnstage: vi.fn(),
    gitWorktrees: vi.fn().mockResolvedValue([]),
    gitCreateWorktree: vi.fn().mockResolvedValue({ success: true, path: 'C:/workspace/.pit-agent-worktrees/agent-a', branch: 'agent/agent-a' }),
    gitRemoveWorktree: vi.fn().mockResolvedValue({ success: true }),
    gitCreateDraftPr: vi.fn().mockResolvedValue({ success: true, url: 'https://example.test/pr/1' }),
    terminalCreate: vi.fn().mockResolvedValue({ success: true, sandbox: { requested: false, isolated: false, backend: 'none' } }),
    terminalSandboxInfo: vi.fn().mockResolvedValue({ setting: 'off', detected: { backend: 'none', available: false, isolated: false, guarantee: '' }, available: [], image: { name: 'alpine:3.20', present: false }, platform: 'win32', dockerSocketMounted: false }),
    terminalWrite: vi.fn(),
    terminalResize: vi.fn(),
    terminalKill: vi.fn(),
    onTerminalData: vi.fn(),
    onTerminalExit: vi.fn(),
    onTerminalNotice: vi.fn(() => () => {}),
     toolExecute: vi.fn(),
    publishAgentActivity: vi.fn(),
    onAgentActivity: vi.fn(() => () => {}),
    cancelAgentActivity: vi.fn(),
     onRepoIndexStatus: vi.fn(() => () => {}),
    semanticIndexStatus: vi.fn().mockResolvedValue({ state: 'off', root: '', files: 0, maxMb: 200 }),
    semanticIndexRebuild: vi.fn().mockResolvedValue({ state: 'off', root: '', files: 0, maxMb: 200 }),
    semanticIndexClear: vi.fn().mockResolvedValue({ success: true, status: { state: 'idle', root: '', files: 0, maxMb: 200 } }),
    semanticIndexQuery: vi.fn().mockResolvedValue({ hits: [], root: '' }),
    onSemanticIndexStatus: vi.fn(() => () => {}),
    resolveContextMentions: vi.fn(async (payload: { mentions?: Array<any>; query?: string } = {}) => ({
      ok: true,
      mentions: (payload.mentions || []).map((mention: any, index: number) => ({
        id: `${mention.kind || 'file'}:${mention.path || mention.symbol || index}`,
        kind: mention.kind || 'file',
        name: mention.name || String(mention.path || mention.symbol || 'mention').split(/[\\/]/).pop(),
        relativePath: mention.path || mention.symbol || 'context',
        tokens: 10,
        trimmed: false,
        content: `[${mention.kind || 'file'}] ${mention.path || mention.symbol || 'context'}`,
        request: mention,
      })),
      totalTokens: (payload.mentions || []).length * 10,
      budgetTokens: 12000,
      blocked: false,
    })),
    contextMentionSymbols: vi.fn().mockResolvedValue({ symbols: [] }),
    vscodeStatus: vi.fn().mockResolvedValue({
      connected: false,
      bridgeFile: '',
      commandsPending: 0,
      message: 'Not connected',
      setup: {
        vscodeAvailable: false,
        vsixPath: '',
        installReady: false,
        downloadUrl: 'https://code.visualstudio.com/Download',
        message: 'VS Code not found',
      },
      state: null,
    }),
    vscodeInstallBridge: vi.fn().mockResolvedValue({ result: 'Installed' }),
    vscodeOpenWorkspace: vi.fn().mockResolvedValue({ result: 'Opened' }),
    onCheckpointCreated: vi.fn(() => () => {}),
    onCheckpointUpdated: vi.fn(() => () => {}),
    loadSettings: vi.fn(),
    saveSettings: vi.fn(),
    ollamaModels: vi.fn().mockResolvedValue({ models: [] }),
    ollamaPullSmallModel: vi.fn().mockResolvedValue({ success: true }),
    aiChat: vi.fn(),
    aiCancel: vi.fn().mockResolvedValue({ success: true }),
    aiListModels: vi.fn().mockResolvedValue([]),
    aiInlineComplete: vi.fn().mockResolvedValue({ text: '' }),
    aiInlineCancel: vi.fn().mockResolvedValue({ success: true }),
    aiSelectionEdit: vi.fn().mockResolvedValue({ requestId: 'selection-edit-test' }),
    aiSelectionEditCancel: vi.fn().mockResolvedValue({ success: true }),
    onSelectionEditStream: vi.fn(() => () => {}),
    aiCompareStart: vi.fn().mockResolvedValue({ error: 'Model compare is off. Turn it on in Settings → Models.', code: 'COMPARE_DISABLED' }),
    aiCompareCancel: vi.fn().mockResolvedValue({ success: true }),
    onCompareStream: vi.fn(() => () => {}),
    onAIStream: vi.fn(() => () => {}),
     openPath: vi.fn(),
     showItemInFolder: vi.fn(),
     listPrerequisites: vi.fn().mockResolvedValue(getSetupCatalog('win32')),
     openOfficialPrerequisite: vi.fn().mockResolvedValue({ success: true }),
     downloadPrerequisite: vi.fn().mockResolvedValue({ success: false, error: 'not configured in test' }),
     cancelPrerequisite: vi.fn().mockResolvedValue({ success: true }),
     onPrerequisiteProgress: vi.fn(() => () => {}),
    saveConversation: vi.fn().mockResolvedValue({ success: true }),
    listConversations: vi.fn().mockResolvedValue([]),
    deleteConversation: vi.fn().mockResolvedValue({ success: true }),
    updateConversation: vi.fn().mockResolvedValue({ version: 2 }),
    exportConversation: vi.fn().mockResolvedValue({ success: true }),
     importConversations: vi.fn().mockResolvedValue([]),
    listConversationFolders: vi.fn().mockResolvedValue({ schemaVersion: 2, folders: [], readOnly: false, migratedFromV1: false }),
    createConversationFolder: vi.fn().mockImplementation(async (input: { name: string } | string) => ({ folder: { id: 'folder-test', name: typeof input === 'string' ? input : input.name, createdAt: 1, pinned: false } })),
    renameConversationFolder: vi.fn().mockImplementation(async (id: string, name: string) => ({ folder: { id, name, createdAt: 1, pinned: false } })),
    pinConversationFolder: vi.fn().mockImplementation(async (id: string, pinned: boolean) => ({ folder: { id, name: 'Folder', createdAt: 1, pinned } })),
    deleteConversationFolder: vi.fn().mockResolvedValue({ success: true, folderId: 'folder-test', mode: 'keep-chats', conversationIds: [] }),
    moveConversation: vi.fn().mockResolvedValue({ success: true }),
    pinConversation: vi.fn().mockResolvedValue({ success: true }),
    readDiagnostics: vi.fn(),
    copyDiagnostics: vi.fn().mockResolvedValue({ success: true }),
     recordDiagnostics: vi.fn().mockResolvedValue({ success: true }),
     readAuditLog: vi.fn().mockResolvedValue([]),
     exportAuditLog: vi.fn().mockResolvedValue({ success: true }),
     lspDiagnostics: vi.fn().mockResolvedValue([]),
    lspDefinition: vi.fn().mockResolvedValue(null),
    lspReferences: vi.fn().mockResolvedValue([]),
    lspRename: vi.fn().mockResolvedValue({ replacements: 0, updatedFiles: [], errors: [] }),
    projectMemoryLoad: vi.fn().mockResolvedValue({ content: '', updatedAt: 0, fingerprint: '' }),
    projectNotesLoad: vi.fn().mockResolvedValue({ version: 1, workspace: '', updatedAt: 0, content: '' }),
    memorySearch: vi.fn().mockResolvedValue([]),
    globalNotesLoad: vi.fn().mockResolvedValue({ content: '' }),
    projectNotesSave: vi.fn().mockResolvedValue({ version: 1, workspace: '', updatedAt: 0, content: '' }),
    listCheckpoints: vi.fn().mockResolvedValue([]),
    restoreCheckpoint: vi.fn(),
    repoMcpStatus: vi.fn().mockResolvedValue({ workspace: null, relativePath: '.agents/mcp.json', exists: false, valid: false, approved: false, stale: false, servers: [] }),
    repoMcpApprove: vi.fn(),
    repoMcpRevoke: vi.fn(),
    updateStatus: vi.fn().mockResolvedValue({ state: 'idle', message: 'Not checked' }),
    checkForUpdates: vi.fn().mockResolvedValue({ state: 'current', message: 'Current' }),
    installUpdate: vi.fn(),
    onUpdateStatus: vi.fn(() => () => {}),
  },
  writable: true,
})

// Mock ResizeObserver (not available in jsdom)
global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// Mock IntersectionObserver
Object.defineProperty(global, 'IntersectionObserver', {
  writable: true,
  value: class IntersectionObserver {
    root = null
    rootMargin = ''
    thresholds = []
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
  },
})

// React deliberately logs the component stack when an ErrorBoundary test throws.
// Those tests assert the fallback UI; keep real unexpected console errors visible.
const originalConsoleError = console.error.bind(console)
const filteredConsoleError = (...args: unknown[]) => {
  const text = args.map((value) => String(value)).join(' ')
  if (/Error: Test(?:$|\s)|Test error|Specific error message|Integration test crash|specific error 42|\bcrash\b/.test(text)) return
  originalConsoleError(...args)
}
const installFilteredConsoleErrorMock = () => {
  console.error = filteredConsoleError
  if (typeof window !== 'undefined') window.console.error = filteredConsoleError
}

installFilteredConsoleErrorMock()
beforeEach(installFilteredConsoleErrorMock)
