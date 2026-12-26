/**
 * @author Virender Dhiman
 * @year 2025
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * CommandPalette — quick-open (Ctrl+P) and command palette (Ctrl+Shift+P / Ctrl+K)
 *
 * Quick navigation:
 * - Files mode (Ctrl+P): fuzzy search files inside the open workspace roots,
 *   recent files boosted to the top, filter debounced, list capped and virtualized.
 * - Commands mode (Ctrl+Shift+P): app and editor commands with shortcut hints.
 * - Ctrl+K toggles the palette; Tab switches between files and commands.
 * - Arrow keys move, Enter selects, Escape closes and returns focus to the previous element.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import { SETTINGS_COMMANDS } from '../lib/settingsNavigation'
import { mergeLayoutPreferences, normalizeLayoutPreferences, type LayoutPreferences } from '../lib/layoutPersistence'
import { FILE_FILTER_DEBOUNCE_MS, MAX_FILE_RESULTS, filterPaletteCommands, rankWorkspaceFiles } from '../lib/paletteSearch'

interface Command {
  id: string
  label: string
  description?: string
  category: string
  icon: string
  shortcut?: string
  action: () => void
}

const LISTBOX_ID = 'vd-palette-listbox'
const FILE_ROW_HEIGHT = 46
const FILE_VIEWPORT_HEIGHT = 300
const FILE_OVERSCAN = 4
const optionId = (index: number) => `vd-palette-option-${index}`

function dispatchEditor(name: string) {
  window.dispatchEvent(new Event(name))
}

export default function CommandPalette() {
  const {
    showCommandPalette, setShowCommandPalette,
    paletteMode, setPaletteMode: setMode,
    setActivePanel, allFiles, setSelectedFile, addOpenFile,
    workspacePath, setWorkspacePath,
    clearMessages, settings, requestSettingsPage, recentFiles,
    splitEditor, closeSplit,
  } = useStore()

  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  const mode = paletteMode

  const updateLayoutSettings = useCallback((patch: Partial<LayoutPreferences>) => {
    const current = useStore.getState()
    const nextSettings = { ...current.settings, layout: mergeLayoutPreferences(current.settings.layout, patch) }
    current.setSettings(nextSettings)
    void window.api.saveSettings(nextSettings)
  }, [])

  const toggleLayoutFlag = useCallback((key: 'sidebarCollapsed' | 'terminalCollapsed' | 'historyCollapsed') => {
    const current = useStore.getState()
    const layoutNow = normalizeLayoutPreferences(current.settings.layout)
    updateLayoutSettings({ [key]: !layoutNow[key] })
  }, [updateLayoutSettings])

  // Build command list
  const commands: Command[] = useMemo(() => {
    const ide = window.api.windowRole === 'ide'
    return [
      { id: 'open-file', label: 'Open File…', description: 'Quick open: fuzzy search workspace files', category: 'Editor', icon: '📄', shortcut: 'Ctrl+P', action: () => { setMode('files') } },
      { id: 'save-file', label: 'Save File', description: 'Save the active editor tab', category: 'Editor', icon: '💾', shortcut: 'Ctrl+S', action: () => { dispatchEditor('vd:code-save'); setShowCommandPalette(false) } },
      { id: 'close-tab', label: 'Close Tab', description: 'Close the active editor tab', category: 'Editor', icon: '✕', shortcut: 'Ctrl+W', action: () => { dispatchEditor('vd:code-close-tab'); setShowCommandPalette(false) } },
      { id: 'go-to-line', label: 'Go to Line…', description: 'Jump to a line in the active editor', category: 'Editor', icon: '↧', shortcut: 'Ctrl+G', action: () => { dispatchEditor('vd:code-goto-line'); setShowCommandPalette(false) } },
      { id: 'format-document', label: 'Format Document', description: 'Format the active editor document', category: 'Editor', icon: '🧹', shortcut: 'Shift+Alt+F', action: () => { dispatchEditor('vd:code-format-document'); setShowCommandPalette(false) } },
      { id: 'split-right', label: 'Split Right', description: 'Open a second editor pane to the right', category: 'Editor', icon: '◫', action: () => { splitEditor('horizontal'); setShowCommandPalette(false) } },
      { id: 'split-down', label: 'Split Down', description: 'Open a second editor pane below', category: 'Editor', icon: '⬓', action: () => { splitEditor('vertical'); setShowCommandPalette(false) } },
      { id: 'close-split', label: 'Close Split', description: 'Return to one editor pane', category: 'Editor', icon: '▢', action: () => { closeSplit(); setShowCommandPalette(false) } },
      { id: 'open-folder', label: 'Open Folder', description: 'Open a workspace folder', category: 'Workspace', icon: '📂', action: async () => { try { const dir = await window.api.openDirectory(); if (dir) { setWorkspacePath(dir); setShowCommandPalette(false) } } catch (err) { console.error('Failed to open folder:', err) } } },
      { id: 'toggle-sidebar', label: 'Toggle Sidebar', description: 'Show or hide the workspace sidebar or explorer', category: 'View', icon: '◧', shortcut: ide ? 'Ctrl+B' : undefined, action: () => { toggleLayoutFlag('sidebarCollapsed'); setShowCommandPalette(false) } },
      { id: 'toggle-terminal', label: 'Toggle Terminal', description: 'Show/hide the terminal panel', category: 'View', icon: '⬛', shortcut: 'Ctrl+`', action: () => { if (ide) toggleLayoutFlag('terminalCollapsed'); else updateLayoutSettings({ rightPanelTab: 'terminal', launcherCollapsed: false }); setShowCommandPalette(false) } },
      { id: 'toggle-chat', label: 'Toggle Agent Chat', description: 'Show or hide the agent chat panel', category: 'View', icon: '🤖', shortcut: 'Ctrl+Shift+A', action: () => { if (ide) toggleLayoutFlag('historyCollapsed'); else setActivePanel('chat'); setShowCommandPalette(false) } },
      { id: 'panel-chat', label: 'Go to Agent Chat', category: 'Navigation', icon: '🤖', shortcut: 'Ctrl+Shift+A', action: () => { if (ide) updateLayoutSettings({ historyCollapsed: false }); else setActivePanel('chat'); setShowCommandPalette(false) } },
      { id: 'panel-files', label: 'Go to File Browser', category: 'Navigation', icon: '📁', shortcut: 'Ctrl+B', action: () => { setActivePanel('files'); setShowCommandPalette(false) } },
      { id: 'panel-git', label: 'Go to Git', category: 'Navigation', icon: '🔀', action: () => { setActivePanel('git'); setShowCommandPalette(false) } },
      { id: 'panel-branches', label: 'Go to Branch Manager', category: 'Navigation', icon: '🌿', action: () => { setActivePanel('branches'); setShowCommandPalette(false) } },
      { id: 'panel-tasks', label: 'Go to Tasks', category: 'Navigation', icon: '📋', action: () => { setActivePanel('tasks'); setShowCommandPalette(false) } },
      { id: 'panel-settings', label: 'Go to Settings', description: 'Open settings pages and controls', category: 'Navigation', icon: '⚙️', shortcut: 'Ctrl+,', action: () => { setActivePanel('settings'); setShowCommandPalette(false) } },
      { id: 'open-help', label: 'Open Help', description: 'Open help and keyboard shortcuts', category: 'Help', icon: '❓', shortcut: 'Ctrl+Shift+/', action: () => { setActivePanel('help'); setShowCommandPalette(false) } },
      { id: 'new-chat', label: 'New Chat', description: 'Start a new chat; the current one stays in history', category: 'Agent', icon: '＋', action: () => { clearMessages(); setActivePanel('chat'); setShowCommandPalette(false) } },
      { id: 'panel-sessions', label: 'Go to Chat History', category: 'Navigation', icon: '💾', action: () => { setActivePanel('sessions'); setShowCommandPalette(false) } },
      { id: 'git-status', label: 'Show Git Status', category: 'Git', icon: '📊', shortcut: 'Ctrl+Shift+G', action: () => { setActivePanel('git'); setShowCommandPalette(false) } },
      { id: 'active-provider', label: `Active Model: ${settings.providers.find(p => p.id === settings.activeProvider)?.name || settings.activeProvider}`, category: 'Agent', icon: '🤖', action: () => { setActivePanel('settings'); setShowCommandPalette(false) } },
      ...SETTINGS_COMMANDS.map((item) => ({ ...item, action: () => { const page = item.category.replace(/^Settings · /, '') as any; requestSettingsPage(page); setActivePanel('settings'); setShowCommandPalette(false) } })),
    ]
  }, [settings, requestSettingsPage, setMode, setShowCommandPalette, setWorkspacePath, clearMessages, setActivePanel, toggleLayoutFlag, updateLayoutSettings, splitEditor, closeSplit])

  // Debounced filter query (used by quick-open file search)
  useEffect(() => {
    if (!showCommandPalette) return
    const timer = window.setTimeout(() => setDebouncedQuery(query), query ? FILE_FILTER_DEBOUNCE_MS : 0)
    return () => window.clearTimeout(timer)
  }, [query, showCommandPalette])

  // File results: workspace roots only, recent files boosted, capped for large trees
  const fileResults = useMemo(
    () => rankWorkspaceFiles(allFiles, workspacePath, debouncedQuery, recentFiles, MAX_FILE_RESULTS),
    [debouncedQuery, allFiles, workspacePath, recentFiles],
  )

  // Command results
  const commandResults = useMemo(() => filterPaletteCommands(commands, query), [query, commands])

  const itemCount = mode === 'files' ? fileResults.length : commandResults.length

  const listResetKey = `${mode}\u0000${debouncedQuery}`
  const [prevListResetKey, setPrevListResetKey] = useState(listResetKey)
  if (listResetKey !== prevListResetKey) {
    setPrevListResetKey(listResetKey)
    setSelectedIndex(0)
    setScrollTop(0)
  }
  const maxSelectedIndex = Math.max(0, itemCount - 1)
  if (selectedIndex > maxSelectedIndex) setSelectedIndex(maxSelectedIndex)
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [debouncedQuery, mode])

  const [prevShowPalette, setPrevShowPalette] = useState(showCommandPalette)
  if (showCommandPalette !== prevShowPalette) {
    setPrevShowPalette(showCommandPalette)
    if (showCommandPalette) {
      setQuery('')
      setDebouncedQuery('')
      setSelectedIndex(0)
      setScrollTop(0)
    }
  }

  // Open: remember focus, reset the query, focus the input. Close: return focus.
  useEffect(() => {
    if (showCommandPalette) {
      wasOpenRef.current = true
      if (document.activeElement instanceof HTMLElement && document.activeElement !== inputRef.current) {
        previousFocusRef.current = document.activeElement
      }
      inputRef.current?.focus()
      return
    }
    if (!wasOpenRef.current) return
    wasOpenRef.current = false
    const target = previousFocusRef.current
    previousFocusRef.current = null
    if (target && target.isConnected) target.focus()
  }, [showCommandPalette])

  // Shortcuts: Ctrl+P quick-open (files), Ctrl+Shift+P commands, Ctrl+K toggle, Escape close
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const state = useStore.getState()
      const mod = e.metaKey || e.ctrlKey
      if (!mod) {
        if (e.key === 'Escape' && state.showCommandPalette) {
          e.preventDefault()
          state.setShowCommandPalette(false)
        }
        return
      }
      const key = e.key.toLowerCase()
      if (e.shiftKey && key === 'p') {
        e.preventDefault()
        state.openCommandPalette('commands')
        return
      }
      if (!e.shiftKey && key === 'p') {
        e.preventDefault()
        state.openCommandPalette('files')
        return
      }
      if (!e.shiftKey && key === 'k') {
        e.preventDefault()
        state.toggleCommandPalette()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // Keep the selected row visible in the virtualized file list
  useEffect(() => {
    if (!showCommandPalette) return
    const list = listRef.current
    if (!list) return
    if (mode === 'files') {
      const top = selectedIndex * FILE_ROW_HEIGHT
      const bottom = top + FILE_ROW_HEIGHT
      if (top < list.scrollTop) {
        list.scrollTop = top
        setScrollTop(top)
      } else if (bottom > list.scrollTop + FILE_VIEWPORT_HEIGHT) {
        const next = bottom - FILE_VIEWPORT_HEIGHT
        list.scrollTop = next
        setScrollTop(next)
      }
      return
    }
    const item = list.querySelector<HTMLElement>(`#${optionId(selectedIndex)}`)
    item?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedIndex, mode, showCommandPalette])

  const selectFile = useCallback((path: string) => {
    setSelectedFile(path)
    addOpenFile(path)
    setShowCommandPalette(false)
  }, [addOpenFile, setSelectedFile, setShowCommandPalette])

  const executeSelected = useCallback(() => {
    if (mode === 'files') {
      const file = fileResults[selectedIndex]
      if (file) selectFile(file.path)
      return
    }
    const command = commandResults[selectedIndex]
    if (command) command.action()
  }, [selectedIndex, mode, fileResults, commandResults, selectFile])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const maxIndex = itemCount - 1
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIndex((i) => (maxIndex < 0 ? 0 : Math.min(i + 1, maxIndex)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      executeSelected()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setShowCommandPalette(false)
    } else if (e.key === 'Tab') {
      e.preventDefault()
      setMode(mode === 'files' ? 'commands' : 'files')
    }
  }

  if (!showCommandPalette) return null

  const visibleStart = Math.max(0, Math.floor(scrollTop / FILE_ROW_HEIGHT) - FILE_OVERSCAN)
  const visibleEnd = Math.min(fileResults.length, Math.ceil((scrollTop + FILE_VIEWPORT_HEIGHT) / FILE_ROW_HEIGHT) + FILE_OVERSCAN)
  const activeId = itemCount > 0 ? optionId(Math.min(selectedIndex, itemCount - 1)) : undefined

  return (
    <div
      role="presentation"
      style={{
        position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
        background: 'var(--overlay-scrim)', zIndex: 1000,
        display: 'flex', justifyContent: 'center', paddingTop: '15vh',
      }}
      onClick={(e) => { if (e.target === e.currentTarget) setShowCommandPalette(false) }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'files' ? 'Quick open' : 'Command palette'}
        style={{
          width: 560, maxHeight: 440, display: 'flex', flexDirection: 'column',
          background: 'var(--bg-secondary)', border: '1px solid var(--border)',
          borderRadius: 12, overflow: 'hidden',
          boxShadow: '0 20px 60px rgba(0,0,0,0.5)',
        }}
      >
        {/* Search bar */}
        <div style={{ display: 'flex', alignItems: 'center', padding: '12px 16px', gap: 10, borderBottom: '1px solid var(--border)' }}>
          <span style={{ fontSize: 16, color: 'var(--text-muted)' }} aria-hidden="true">
            {mode === 'files' ? '📁' : '⚡'}
          </span>
          <input
            ref={inputRef}
            className="vd-palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            role="combobox"
            aria-expanded="true"
            aria-controls={LISTBOX_ID}
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            aria-label={mode === 'files' ? 'Search files' : 'Search commands'}
            placeholder={mode === 'files' ? 'Search files...' : 'Type a command...'}
            autoComplete="off"
            spellCheck={false}
            style={{
              flex: 1, background: 'transparent', border: 'none',
              color: 'var(--text-primary)', fontSize: 15, fontFamily: 'inherit', borderRadius: 6,
            }}
          />
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              onClick={() => setMode('files')}
              style={{
                padding: '2px 8px', borderRadius: 4, fontSize: 11, cursor: 'pointer',
                background: mode === 'files' ? 'var(--accent)' : 'var(--bg-tertiary)',
                color: mode === 'files' ? 'white' : 'var(--text-secondary)',
                border: 'none',
              }}
            >
              Files
            </button>
            <button
              onClick={() => setMode('commands')}
              style={{
                padding: '2px 8px', borderRadius: 4, fontSize: 11, cursor: 'pointer',
                background: mode === 'commands' ? 'var(--accent)' : 'var(--bg-tertiary)',
                color: mode === 'commands' ? 'white' : 'var(--text-secondary)',
                border: 'none',
              }}
            >
              Commands
            </button>
          </div>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Tab to switch</span>
        </div>

        {/* Results */}
        <div
          ref={listRef}
          id={LISTBOX_ID}
          role="listbox"
          aria-label={mode === 'files' ? 'Workspace files' : 'Commands'}
          onScroll={mode === 'files' ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
          style={{ flex: 1, overflowY: 'auto', padding: '4px 0', maxHeight: mode === 'files' ? FILE_VIEWPORT_HEIGHT : 360, outline: 'none' }}
        >
          {mode === 'files' ? (
            fileResults.length === 0 ? (
              <div style={{ padding: '20px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
                {workspacePath ? 'No files match your search' : 'Open a folder first (Ctrl+Shift+P → Open Folder)'}
              </div>
            ) : (
              <div style={{ position: 'relative', height: fileResults.length * FILE_ROW_HEIGHT }}>
              <div style={{ transform: `translateY(${visibleStart * FILE_ROW_HEIGHT}px)` }}>
              {fileResults.map((file, i) => (i < visibleStart || i >= visibleEnd) ? null : (
                <div
                  className="vd-palette-row"
                  id={optionId(i)}
                  role="option"
                  aria-selected={selectedIndex === i}
                  aria-setsize={fileResults.length}
                  aria-posinset={i + 1}
                  onMouseDown={(e) => e.preventDefault()}
                  key={file.path}
                  onClick={() => { setSelectedFile(file.path); addOpenFile(file.path); setShowCommandPalette(false) }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 10, padding: '8px 16px',
                    cursor: 'pointer', fontSize: 13,
                    background: selectedIndex === i ? 'var(--accent-soft)' : 'transparent',
                    borderLeft: selectedIndex === i ? '2px solid var(--accent)' : '2px solid transparent',
                  }}
                >
                  <span>{file.isDirectory ? '📁' : getFileIcon(file.name)}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {file.name}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {file.path}
                    </div>
                  </div>
                </div>
              ))}
              </div>
              </div>
            )
          ) : (
            commandResults.length === 0 ? (
              <div style={{ padding: '20px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
                No commands match
              </div>
            ) : (
              (() => {
                let lastCategory = ''
                return commandResults.map((cmd, i) => {
                  const showCategory = cmd.category !== lastCategory
                  lastCategory = cmd.category
                  return (
                    <div key={cmd.id} role="presentation">
                      {showCategory && (
                        <div style={{
                          padding: '6px 16px', fontSize: 11, fontWeight: 600,
                          color: 'var(--text-muted)', textTransform: 'uppercase',
                          marginTop: i > 0 ? 6 : 0,
                        }}>
                          {cmd.category}
                        </div>
                      )}
                      <div
                        id={optionId(i)}
                        role="option"
                        aria-selected={selectedIndex === i}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={cmd.action}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 10, padding: '7px 16px',
                          cursor: 'pointer', fontSize: 13,
                          background: selectedIndex === i ? 'var(--accent-soft)' : 'transparent',
                          borderLeft: selectedIndex === i ? '2px solid var(--accent)' : '2px solid transparent',
                        }}
                      >
                        <span style={{ width: 20, textAlign: 'center' }}>{cmd.icon}</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 500 }}>{cmd.label}</div>
                          {cmd.description && (
                            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{cmd.description}</div>
                          )}
                        </div>
                        {cmd.shortcut && (
                          <span style={{
                            padding: '2px 6px', borderRadius: 4, fontSize: 11, fontFamily: 'monospace',
                            background: 'var(--bg-tertiary)', color: 'var(--text-muted)',
                          }}>
                            {cmd.shortcut}
                          </span>
                        )}
                      </div>
                    </div>
                  )
                })
              })()
            )
          )}
        </div>

        {/* Footer */}
        <div style={{
          padding: '6px 16px', borderTop: '1px solid var(--border)',
          display: 'flex', gap: 16, fontSize: 11, color: 'var(--text-muted)',
        }}>
          <span>↑↓ Navigate</span>
          <span>Enter Select</span>
          <span>Tab Switch</span>
          <span>Esc Close</span>
        </div>
      </div>
    </div>
  )
}

function getFileIcon(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() || ''
  const map: Record<string, string> = {
    ts: '🟦', tsx: '🟦', js: '🟨', jsx: '🟨', json: '📦',
    md: '📝', css: '🎨', html: '🌐', py: '🐍', rs: '🦀',
    go: '🔵', yaml: '⚙️', yml: '⚙️', toml: '⚙️', sh: '⬛',
    dockerfile: '🐳', gitignore: '👻',
  }
  return map[ext] || '📄'
}
