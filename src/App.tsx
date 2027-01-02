/**
 * @author Virender Dhiman
 * @year 2025
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from './store'
import WorkspaceSidebar from './components/WorkspaceSidebar'
import AgentChat from './components/AgentChat'
import FileBrowser from './components/FileBrowser'
import GitPanel from './components/GitPanel'
import MultiTerminal from './components/MultiTerminal'
import RightToolPanel from './components/RightToolPanel'
import SettingsPanel from './components/SettingsPanel'
import TaskPanel from './components/TaskPanel'
import BranchManager from './components/BranchManager'
import SessionsPanel from './components/SessionsPanel'
import VsCodeBridgePanel from './components/VsCodeBridgePanel'
import SearchResults from './components/SearchResults'
import CommandPalette from './components/CommandPalette'
import PrerequisiteSetup from './components/PrerequisiteSetup'
import HelpPanel from './components/HelpPanel'
import BackgroundAgentsPanel from './components/BackgroundAgentsPanel'
import SurfaceSwitch from './components/SurfaceSwitch'
import AppMenuBar from './components/AppMenuBar'
import CodeWorkspace from './components/CodeWorkspace'
import MoveProgressBanner from './components/MoveProgressBanner'
import { isTerminalPanelShortcut, mergeLayoutPreferences, normalizeLayoutPreferences, type LayoutPreferences } from './lib/layoutPersistence'
import { initialSharedStateReady } from './lib/sharedStateSync'
import type { Panel, SharedAppState } from './types'
import { APP_NAME } from './lib/brand'
import { applyThemePreference, normalizeThemePreference } from './lib/theme'
import { attachDialogFocus } from './lib/dialogFocus'
import { createCleanTab, isTabDirty, markTabSaved, type EditorTabState } from './lib/editorTabs'
import type { WorkspaceInfo } from './lib/workspaceRoots'

type StoreSnapshot = ReturnType<typeof useStore.getState>
type ScheduledApproval = { taskId: string; runId: string; taskName?: string; prompt: string }

function ScheduledTaskApprovalOverlay({ request, onDecision }: { request: ScheduledApproval | null; onDecision: (approved: boolean) => void }) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(() => onDecision(false))
  onCloseRef.current = () => onDecision(false)
  useEffect(() => {
    if (!request) return
    return attachDialogFocus(dialogRef.current, () => onCloseRef.current())
  }, [request])
  if (!request) return null
  return <div className="vd-scheduled-approval-overlay" role="dialog" aria-modal="true" aria-label="Scheduled task approval"><div ref={dialogRef} className="vd-scheduled-approval-card"><h2>Scheduled task approval</h2><strong>{request.taskName || 'Scheduled task'}</strong><p>Review this prompt before it runs through the normal approval policy.</p><pre>{request.prompt}</pre><div className="pit-settings-control"><button onClick={() => onDecision(false)}>Deny</button><button onClick={() => onDecision(true)}>Approve</button></div></div></div>
}

function buildSharedState(state: StoreSnapshot): SharedAppState {
  const dirtyFiles = state.getDirtyFiles?.() || state.dirtyFiles || []
  return {
    version: 1,
    workspacePath: state.workspacePath,
    files: state.files.length > 0 ? state.files : state.allFiles,
    selectedFile: state.selectedFile,
    openFiles: state.openFiles,
    fileContent: state.fileContent,
    fileDirty: dirtyFiles.length > 0 || state.fileDirty,
    dirtyFiles,
    gitStatus: state.gitStatus,
    gitLog: state.gitLog,
    settings: {
      ...state.settings,
      providers: state.settings.providers.map((provider) => ({ ...provider, apiKey: '' })),
    },
    messages: state.messages,
    projectNotes: state.projectNotes,
    currentSessionId: state.currentSessionId,
    planMode: state.planMode,
    terminalTabs: state.terminalTabs,
    activeTerminalTab: state.activeTerminalTab,
    terminalEntries: state.terminalEntries,
  }
}

function applySharedState(snapshot: SharedAppState): void {
  const current = useStore.getState()
  const providers = snapshot.settings.providers.map((provider) => ({
    ...provider,
    apiKey: provider.apiKey || current.settings.providers.find((item) => item.id === provider.id)?.apiKey || '',
  }))
  const dirtyMap = new Map((snapshot.dirtyFiles || []).map((entry) => [entry.path, entry.content]))
  const openTabs: Record<string, EditorTabState> = { ...current.openTabs }
  const markDirtyTab = (path: string, content: string) => {
    openTabs[path] = {
      ...createCleanTab(content),
      content,
      savedContent: content,
      currentVersionId: 1,
      savedVersionId: 0,
      savedAltVersionId: null,
    }
  }
  for (const path of snapshot.openFiles || []) {
    if (dirtyMap.has(path)) {
      markDirtyTab(path, dirtyMap.get(path)!)
    } else if (!openTabs[path]) {
      const content = path === snapshot.selectedFile ? snapshot.fileContent : ''
      openTabs[path] = createCleanTab(content)
    } else if (isTabDirty(openTabs[path])) {
      // Partial close-save removed this path from dirtyFiles — mark the open tab clean.
      openTabs[path] = markTabSaved(openTabs[path], openTabs[path].content)
    }
  }
  if (snapshot.selectedFile && dirtyMap.has(snapshot.selectedFile)) {
    markDirtyTab(snapshot.selectedFile, dirtyMap.get(snapshot.selectedFile)!)
  } else if (snapshot.selectedFile && snapshot.fileContent && !openTabs[snapshot.selectedFile]) {
    openTabs[snapshot.selectedFile] = snapshot.fileDirty
      ? { ...createCleanTab(snapshot.fileContent), currentVersionId: 1, savedVersionId: 0 }
      : createCleanTab(snapshot.fileContent)
  }
  // Editor split state is runtime only: shared state must not overwrite it.
  // selectedFile still mirrors the focused pane after a shared-state update.
  const sharedOpenFiles = snapshot.openFiles || []
  const paneFiles = { ...current.paneFiles }
  let editorSplit = current.editorSplit
  let activePane = current.activePane
  if (editorSplit === 'none') {
    paneFiles.primary = snapshot.selectedFile
    paneFiles.secondary = null
    activePane = 'primary'
  } else {
    if (paneFiles.secondary && !sharedOpenFiles.includes(paneFiles.secondary)) paneFiles.secondary = null
    if (!paneFiles.secondary) {
      editorSplit = 'none'
      activePane = 'primary'
      paneFiles.primary = snapshot.selectedFile
    } else if (paneFiles.primary && !sharedOpenFiles.includes(paneFiles.primary)) {
      paneFiles.primary = snapshot.selectedFile
    }
  }
  const focusedFile = activePane === 'primary' ? paneFiles.primary : paneFiles.secondary
  const focusedContent = focusedFile && focusedFile !== snapshot.selectedFile
    ? (openTabs[focusedFile]?.content ?? '')
    : snapshot.fileContent
  const dirtyFiles = snapshot.dirtyFiles || [...dirtyMap.entries()].map(([path, content]) => ({ path, content }))
  useStore.setState({
    workspacePath: snapshot.workspacePath,
    currentDirectory: snapshot.workspacePath,
    files: snapshot.files,
    allFiles: snapshot.files,
    selectedFile: focusedFile,
    openFiles: snapshot.openFiles,
    openTabs,
    paneFiles,
    editorSplit,
    activePane,
    fileContent: focusedContent,
    fileDirty: dirtyFiles.length > 0 || snapshot.fileDirty,
    dirtyFiles,
    gitStatus: snapshot.gitStatus,
    gitLog: snapshot.gitLog,
    settings: { ...snapshot.settings, providers },
    messages: snapshot.messages,
    projectNotes: snapshot.projectNotes || '',
    currentSessionId: snapshot.currentSessionId,
    planMode: snapshot.planMode,
    terminalTabs: snapshot.terminalTabs,
    activeTerminalTab: snapshot.activeTerminalTab,
    terminalEntries: snapshot.terminalEntries,
  })
}

export default function App() {
  const {
    setSettings, settings, workspacePath, setWorkspacePath, setWorkspaceRoots, setWorkspaceCorrupt,
    workspaceCorrupt, workspaceCorruptMessage,
    setProjectMemory, setProjectNotes, setWorkspaceRules,
    activePanel,
    setIsRepo, setGitStatus, setFiles, setAllFiles, setRepoIndexStatus, setActivePanel, toggleCommandPalette,
  } = useStore()
  const resizeCleanup = useRef<(() => void) | null>(null)
  const [scheduledApprovals, setScheduledApprovals] = useState<ScheduledApproval[]>([])
  const [workspaceRecoveryError, setWorkspaceRecoveryError] = useState('')
  const handledScheduledRuns = useRef(new Set<string>())
  const layout = normalizeLayoutPreferences(settings.layout)
  const sidebarCollapsed = layout.sidebarCollapsed
  const launcherCollapsed = layout.launcherCollapsed
  const isIdeWindow = window.api.windowRole === 'ide'
  const codeMode = isIdeWindow
  const syncApplying = useRef(false)
  const sharedHydrated = useRef(false)
  const syncTimer = useRef<number | null>(null)
  const lastPublishedState = useRef('')

  useLayoutEffect(() => {
    applyThemePreference(document.documentElement, settings.theme)
  }, [settings.theme])

  const persistTerminalToggle = () => {
    const current = useStore.getState()
    const nextLayout = mergeLayoutPreferences(current.settings.layout, { rightPanelTab: 'terminal', launcherCollapsed: false })
    const nextSettings = { ...current.settings, layout: nextLayout }
    setSettings(nextSettings)
    void window.api.saveSettings(nextSettings)
  }

  useEffect(() => {
    let cancelled = false
    type RootListPayload = { workspace?: WorkspaceInfo | null; corrupt?: boolean; corruptMessage?: string } | null | undefined
    const applyWorkspace = (payload: RootListPayload) => {
      if (cancelled || !payload || typeof payload !== 'object') return
      setWorkspaceCorrupt(payload.corrupt === true, payload.corruptMessage || '')
      const workspace = 'workspace' in payload ? payload.workspace : null
      if (!workspace || !Array.isArray(workspace.roots) || workspace.roots.length === 0) return
      setWorkspaceRoots(workspace.roots)
      const primary = workspace.roots.find((root) => root.id === workspace.primaryRootId) || workspace.roots[0]
      if (primary && !useStore.getState().workspacePath) setWorkspacePath(primary.path)
    }
    try {
      void Promise.resolve(window.api.workspaceGet?.()).then(applyWorkspace).catch(() => {})
    } catch { /* API mocks without workspace support */ }
    let unsubscribe: (() => void) | undefined
    try { unsubscribe = window.api.onWorkspaceChanged?.((payload) => applyWorkspace(payload)) } catch { /* optional */ }
    return () => {
      cancelled = true
      if (typeof unsubscribe === 'function') unsubscribe()
    }
  }, [setWorkspacePath, setWorkspaceRoots, setWorkspaceCorrupt, workspacePath])

  useEffect(() => {
    let current = true
    if (!workspacePath || settings.workspaceRulesEnabled !== true) {
      setWorkspaceRules('')
      return () => { current = false }
    }
    void window.api.workspaceRulesLoad(workspacePath).then((rules) => {
      if (current && !('error' in rules)) setWorkspaceRules(rules.content)
    }).catch(() => {})
    return () => { current = false }
  }, [workspacePath, settings.workspaceRulesEnabled, setWorkspaceRules])

  useEffect(() => {
    const initialize = async () => {
      try {
        const loadedSettings = await window.api.loadSettings()
        const normalizedSettings = {
          ...loadedSettings,
          theme: normalizeThemePreference(loadedSettings.theme),
          layout: normalizeLayoutPreferences(loadedSettings.layout),
        }
        setSettings(normalizedSettings)
        try {
          const records = await window.api.listConversations()
          if (Array.isArray(records)) useStore.getState().hydrateSessions(records, { restoreLatest: true })
          else console.warn(`Failed to load chat history: ${records.error}`)
          await useStore.getState().loadFolders()
        } catch (err: any) {
          console.warn(`Failed to load chat history: ${err?.message || err}`)
        }

        const restoredState = useStore.getState()
        const activeWorkspace = restoredState.workspacePath || loadedSettings.workspacePath
        if (!activeWorkspace) return
        if (!restoredState.workspacePath) setWorkspacePath(activeWorkspace)
        if (loadedSettings.memoryEnabled === true) {
          window.api.projectMemoryLoad(activeWorkspace).then((memory) => { if (!('error' in memory)) setProjectMemory(memory.content) }).catch(() => {})
          window.api.projectNotesLoad(activeWorkspace).then(async (notes) => { if (!('error' in notes)) { const global = await window.api.globalNotesLoad(); const memories = await window.api.memorySearch('', activeWorkspace); const workspaceMemories = memories.filter((entry) => entry.scope === 'workspace').map((entry) => entry.content); const globalMemories = memories.filter((entry) => entry.scope === 'global').map((entry) => entry.content); setProjectNotes([...workspaceMemories, ...globalMemories, global.content, notes.content].filter(Boolean).join('\n\n').slice(0, 6000)) } }).catch(() => {})
        } else { setProjectMemory(''); setProjectNotes('') }
        window.api.gitIsRepo(activeWorkspace).then((isRepo) => {
          setIsRepo(isRepo)
          if (isRepo) window.api.gitStatus(activeWorkspace).then((status) => { if (!('error' in status)) setGitStatus(status as any) })
        })
        window.api.walkDirectory(activeWorkspace).then((files) => { setFiles(files); setAllFiles(files) })
        if (loadedSettings.indexingEnabled === true) void window.api.toolExecute({ name: 'repo_index', args: {}, workspace: activeWorkspace }).catch(() => {})
      } catch (err: any) {
        console.warn(`Failed to initialize ${APP_NAME}: ${err?.message || err}`)
      }
    }
    void initialize()
    const flush = () => {
      if (isIdeWindow && !sharedHydrated.current) return
      void useStore.getState().flushSessionSave()
      window.api.publishSharedState(buildSharedState(useStore.getState()))
    }
    const checkpointCleanup = window.api.onCheckpointCreated((checkpoint) => useStore.getState().recordCheckpoint(checkpoint))
    const checkpointUpdateCleanup = window.api.onCheckpointUpdated((checkpoint) => useStore.getState().recordCheckpoint(checkpoint))
    const indexStatusCleanup = window.api.onRepoIndexStatus((status) => setRepoIndexStatus(status))
    const trustRejectedCleanup = window.api.onWorkspaceTrustRejected?.((payload) => {
      useStore.getState().addTerminalEntry({
        id: `${Date.now()}-workspace-trust`,
        type: 'error',
        content: payload.message,
        timestamp: Date.now(),
      })
    })
    const autosaveInterval = window.setInterval(flush, 5_000)
    const onVisibility = () => { if (document.visibilityState === 'hidden') flush() }
    window.addEventListener('beforeunload', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('beforeunload', flush)
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearInterval(autosaveInterval)
      checkpointCleanup()
      checkpointUpdateCleanup()
      indexStatusCleanup()
      trustRejectedCleanup?.()
    }
  }, [])

  useEffect(() => {
    const publish = () => {
      syncTimer.current = null
      if (syncApplying.current) return
      const snapshot = buildSharedState(useStore.getState())
      const serialized = JSON.stringify(snapshot)
      if (serialized === lastPublishedState.current) return
      lastPublishedState.current = serialized
      window.api.publishSharedState(snapshot)
    }
    const schedulePublish = () => {
      if (syncApplying.current || syncTimer.current !== null) return
      // Debounced shared-state publish (40ms) — dirtyFiles can lag until flush.
      syncTimer.current = window.setTimeout(publish, 40)
    }
    const flushDirtyNow = () => {
      if (syncTimer.current !== null) {
        window.clearTimeout(syncTimer.current)
        syncTimer.current = null
      }
      publish()
      window.api.ackEditorFlushDirty?.()
    }
    const unsubscribe = useStore.subscribe(schedulePublish)
    const cleanup = window.api.onSharedState((snapshot) => {
      sharedHydrated.current = true
      syncApplying.current = true
      applySharedState(snapshot)
      lastPublishedState.current = JSON.stringify(buildSharedState(useStore.getState()))
      syncApplying.current = false
    })
    const flushCleanup = window.api.onEditorFlushDirty?.(flushDirtyNow)
    void window.api.getSharedState().then((snapshot) => {
      if (snapshot) {
        sharedHydrated.current = true
        syncApplying.current = true
        applySharedState(snapshot)
        lastPublishedState.current = JSON.stringify(buildSharedState(useStore.getState()))
        syncApplying.current = false
      } else if (initialSharedStateReady(isIdeWindow, snapshot)) {
        sharedHydrated.current = true
        schedulePublish()
      } else {
        window.setTimeout(() => {
          if (!sharedHydrated.current) {
            sharedHydrated.current = true
            schedulePublish()
          }
        }, 750)
      }
    }).catch(() => schedulePublish())
    return () => {
      unsubscribe()
      cleanup()
      flushCleanup?.()
      if (syncTimer.current !== null) window.clearTimeout(syncTimer.current)
    }
  }, [])

  useEffect(() => {
    const toggleCodeLayout = (key: 'sidebarCollapsed' | 'terminalCollapsed' | 'historyCollapsed') => {
      const current = useStore.getState()
      const layoutNow = normalizeLayoutPreferences(current.settings.layout)
      const nextSettings = { ...current.settings, layout: mergeLayoutPreferences(current.settings.layout, { [key]: !layoutNow[key] }) }
      setSettings(nextSettings)
      void window.api.saveSettings(nextSettings)
    }
    const handler = (event: KeyboardEvent) => {
      // CommandPalette owns Ctrl+P (quick open), Ctrl+Shift+P (commands), Ctrl+K (toggle), and Escape.
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key === '/') { event.preventDefault(); setActivePanel('help') }
      if (isTerminalPanelShortcut(event)) { event.preventDefault(); persistTerminalToggle() }
      if ((event.metaKey || event.ctrlKey) && event.key === 'g') { if (!codeMode) { event.preventDefault(); setActivePanel('git') } }
      if ((event.metaKey || event.ctrlKey) && event.key === 'b') { event.preventDefault(); if (codeMode) toggleCodeLayout('sidebarCollapsed'); else setActivePanel('files') }
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key === 'A') { event.preventDefault(); if (codeMode) toggleCodeLayout('historyCollapsed'); else setActivePanel('chat') }
      if ((event.metaKey || event.ctrlKey) && event.key === 'n') { event.preventDefault(); void useStore.getState().newChat() }
      if ((event.metaKey || event.ctrlKey) && event.key === ',') { event.preventDefault(); setActivePanel('settings') }
      if ((event.ctrlKey || event.metaKey) && event.altKey && event.shiftKey && event.key.toLowerCase() === 'escape') { event.preventDefault(); void window.api.computerUseStop?.(); const next = { ...useStore.getState().settings, computerUseEnabled: false }; setSettings(next); void window.api.saveSettings(next) }
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'e') { event.preventDefault(); void window.api.openIdeWindow() }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [codeMode, setActivePanel, setSettings])

  useEffect(() => () => { resizeCleanup.current?.() }, [])

  useEffect(() => window.api.onScheduledTaskApproval?.((payload) => setScheduledApprovals((current) => [...current, payload])), [])

  useEffect(() => window.api.onScheduledTaskExecute?.((payload) => {
    if (handledScheduledRuns.current.has(payload.runId)) return
    handledScheduledRuns.current.add(payload.runId)
    setActivePanel('chat')
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('scheduled-task-execute-ui', { detail: payload })), 0)
  }), [setActivePanel])

  const decideScheduledApproval = useCallback(async (approved: boolean) => {
    const request = scheduledApprovals[0]
    if (!request) return
    const result = await window.api.scheduledTaskDecision(request.taskId, request.runId, approved)
    if ('error' in result && result.error) return
    setScheduledApprovals((current) => current.slice(1))
  }, [scheduledApprovals])

  const updateLayout = useCallback((patch: Partial<LayoutPreferences>, persist = false) => {
    const next = mergeLayoutPreferences(useStore.getState().settings.layout, patch)
    const nextSettings = { ...useStore.getState().settings, layout: next }
    setSettings(nextSettings)
    if (persist) void window.api.saveSettings(nextSettings)
  }, [setSettings])

  const beginResize = useCallback((kind: 'sidebarWidth' | 'historyWidth' | 'rightPanelWidth' | 'terminalHeight', event: React.PointerEvent) => {
    event.preventDefault()
    resizeCleanup.current?.()
    const startX = event.clientX
    const startY = event.clientY
    const start = normalizeLayoutPreferences(useStore.getState().settings.layout)
    const onMove = (moveEvent: PointerEvent) => {
      if (kind === 'sidebarWidth') updateLayout({ sidebarWidth: start.sidebarWidth + moveEvent.clientX - startX })
      if (kind === 'historyWidth') updateLayout({ historyWidth: start.historyWidth - (moveEvent.clientX - startX) })
      if (kind === 'rightPanelWidth') updateLayout({ rightPanelWidth: start.rightPanelWidth - (moveEvent.clientX - startX) })
      if (kind === 'terminalHeight') updateLayout({ terminalHeight: start.terminalHeight - (moveEvent.clientY - startY) })
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      resizeCleanup.current = null
      void window.api.saveSettings(useStore.getState().settings)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
    resizeCleanup.current = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp) }
  }, [updateLayout])

  const renderPanel = () => {
    if (activePanel === 'files') return <FileBrowser />
    if (activePanel === 'git') return <GitPanel />
    if (activePanel === 'branches') return <BranchManager />
    if (activePanel === 'tasks') return <TaskPanel />
    if (activePanel === 'sessions') return <SessionsPanel />
    if (activePanel === 'vscode') return <VsCodeBridgePanel />
    if (activePanel === 'agents') return <BackgroundAgentsPanel />
    if (activePanel === 'terminal') return <MultiTerminal />
    if (activePanel === 'settings') return <SettingsPanel />
    if (activePanel === 'search') return <SearchResults />
    if (activePanel === 'help') return <HelpPanel />
    return <AgentChat />
  }

  const recoverWorkspace = async () => {
    setWorkspaceRecoveryError('')
    try {
      const result = await window.api.workspaceRecoverCorrupt?.()
      if (!result) return
      if ('error' in result && result.error) { setWorkspaceRecoveryError(String(result.error)); return }
      useStore.getState().setWorkspaceCorrupt(false, '')
      if (result.workspace && Array.isArray(result.workspace.roots)) setWorkspaceRoots(result.workspace.roots)
    } catch (error) {
      setWorkspaceRecoveryError(error instanceof Error ? error.message : String(error))
    }
  }

  const openFolder = async () => {
    const directory = await window.api.openDirectory()
    if (!directory) return
    setWorkspacePath(directory)
    const files = await window.api.walkDirectory(directory)
    if (Array.isArray(files)) { setFiles(files); setAllFiles(files) }
    const notes = await window.api.projectNotesLoad(directory)
    if (!('error' in notes)) setProjectNotes(notes.content)
    const rules = await window.api.workspaceRulesLoad(directory)
    if (!('error' in rules)) setWorkspaceRules(rules.content)
    setActivePanel('chat')
  }

  return (
    <div className="app-layout vd-app-shell">
      <ScheduledTaskApprovalOverlay request={scheduledApprovals[0] || null} onDecision={(approved) => { void decideScheduledApproval(approved) }} />
      <MoveProgressBanner />
      <CommandPalette />
      <PrerequisiteSetup />
      {!codeMode && activePanel !== 'settings' && <div className="vd-sidebar-slot" style={{ width: sidebarCollapsed ? 36 : layout.sidebarWidth }}>
        <WorkspaceSidebar collapsed={sidebarCollapsed} onToggle={() => updateLayout({ sidebarCollapsed: !sidebarCollapsed }, true)} onSettings={() => setActivePanel('settings')} onHelp={() => setActivePanel('help')} onShortcuts={() => toggleCommandPalette()} />
      </div>}
      {!codeMode && activePanel !== 'settings' && <div className="vd-resize-handle vd-resize-sidebar" role="separator" aria-label="Resize workspace sidebar" onPointerDown={(event) => beginResize('sidebarWidth', event)} />}
      <main className="main-content vd-main-shell">
        <header className="top-bar vd-topbar">
          {!codeMode && <AppMenuBar
            onNewChat={() => { void useStore.getState().newChat(); setActivePanel('chat') }}
            onOpenFolder={() => { void openFolder() }}
            onCommandPalette={toggleCommandPalette}
            onToggleSidebar={() => updateLayout({ sidebarCollapsed: !sidebarCollapsed }, true)}
            onToggleTerminal={persistTerminalToggle}
            onSettings={() => setActivePanel('settings')}
            onHelp={() => setActivePanel('help')}
            onOpenIde={() => { void window.api.openIdeWindow() }}
            onSetPanel={setActivePanel}
            onToggleStatusBar={() => { document.body.classList.toggle('vd-hide-status-bar') }}
            onZoom={(direction) => {
              const current = Number.parseFloat(document.documentElement.style.zoom || '1') || 1
              document.documentElement.style.zoom = direction === 'reset' ? '1' : String(Math.max(0.75, Math.min(1.5, current + (direction === 'in' ? 0.1 : -0.1))))
            }}
            onExit={() => window.close()}
          />}
          <SurfaceSwitch />
          {settings.computerUseEnabled === true && <div className="vd-computer-use-indicator" role="status">Computer use is ON <button onClick={() => { void window.api.computerUseStop?.(); const next = { ...useStore.getState().settings, computerUseEnabled: false }; setSettings(next); void window.api.saveSettings(next) }}>Stop</button></div>}
        </header>

        {workspaceCorrupt && (
          <div role="alert" data-testid="workspace-corrupt-banner" style={{ margin: '8px 14px 0', padding: '8px 10px', borderRadius: 6, border: '1px solid var(--error)', color: 'var(--error)', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span>
              The workspace settings file (workspace.json) is corrupt and was not overwritten. Workspace changes are disabled. {workspaceCorruptMessage}
              {workspaceRecoveryError ? ` Recovery failed: ${workspaceRecoveryError}` : ''}
            </span>
            <button className="btn btn-sm" onClick={() => { void recoverWorkspace() }} title="Keep the bad file as a backup and start again from the legacy folder">Reset workspace</button>
          </div>
        )}

        {codeMode ? <CodeWorkspace layout={layout} onLayout={updateLayout} onOpenFolder={openFolder} onSettings={() => setActivePanel('settings')} onHelp={() => setActivePanel('help')} onCommandPalette={toggleCommandPalette} /> : <div className="vd-workspace-grid">
          <section className={`vd-primary-pane ${activePanel === 'settings' ? 'vd-settings-full-page' : ''}`} aria-label="Primary workspace">
            <div className="vd-primary-content">
              {renderPanel()}
            </div>
          </section>
          {activePanel !== 'settings' && !launcherCollapsed && <RightToolPanel tab={layout.rightPanelTab} width={layout.rightPanelWidth} onTab={(tab) => updateLayout({ rightPanelTab: tab }, true)} onCollapse={() => updateLayout({ launcherCollapsed: true }, true)} onResizeStart={(event) => beginResize('rightPanelWidth', event)} />}
          {activePanel !== 'settings' && launcherCollapsed && <button className="vd-launcher-expand" aria-label="Open tools panel" title="Open tools panel" onClick={() => updateLayout({ launcherCollapsed: false }, true)}>&lt;</button>}
        </div>}
      </main>
    </div>
  )
}
