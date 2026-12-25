/** Local conversation history, folders (#90), resume state, export, and checkpoint timeline. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { sortFolders, useStore } from '../store'
import type { ChatFolder, ChatSession, CheckpointSummary } from '../types'
import { buildSessionHandoff, buildSessionStatusSummary } from '../lib/sessionSummary'

function normalizeWorkspacePath(value: string): string {
  const normalized = value.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const platform = typeof window !== 'undefined' ? window.api?.platform : undefined
  return platform === 'linux' ? normalized : normalized.toLowerCase()
}

type TimelineState = {
  open: boolean
  status: 'loading' | 'ready' | 'error'
  items: CheckpointSummary[]
  error?: string
  expanded?: Record<string, boolean>
  restoringId?: string
  feedback?: string
}

type MenuState = { type: 'chat'; id: string } | { type: 'folder'; id: string } | null

type FolderDialog =
  | { type: 'new-folder'; moveSessionId?: string }
  | { type: 'rename-folder'; id: string; name: string }
  | { type: 'delete-folder'; id: string; name: string; count: number; confirmDeleteChats?: boolean }
  | null

const NO_FOLDER = '__none__'

export default function SessionsPanel() {
  const {
    sessions, loadSession, deleteSession, currentSessionId, newChat, setActivePanel,
    renameSession, toggleSessionPin, reloadSessions, addMessage, setAllFiles,
    workspacePath, tasks, lastVerification, settings, selectedFile, latestCheckpoint,
    clearRestoredCheckpoint,
    folders, foldersReadOnly, foldersError, createFolder, renameFolder, deleteFolder, toggleFolderPin, moveSession,
  } = useStore()
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState('')
  const [handoffCopied, setHandoffCopied] = useState(false)
  const [timelines, setTimelines] = useState<Record<string, TimelineState>>({})
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({})
  const [menu, setMenu] = useState<MenuState>(null)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })
  const [folderDialog, setFolderDialog] = useState<FolderDialog>(null)
  const [folderDraft, setFolderDraft] = useState('')
  const [folderError, setFolderError] = useState('')
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState<string | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const activeSession = sessions.find((session) => session.id === currentSessionId) || null
  const activeProvider = settings.providers.find((provider) => provider.id === settings.activeProvider)
  const statusSummary = buildSessionStatusSummary(activeSession, {
    workspacePath,
    providerName: activeProvider?.name,
    model: activeProvider?.model,
    tasks,
    verification: lastVerification,
    selectedFile,
    checkpointFiles: latestCheckpoint?.files.length,
  })

  const orderedFolders = useMemo(() => sortFolders(folders), [folders])
  const folderById = useMemo(() => new Map(folders.map((folder) => [folder.id, folder])), [folders])
  const folderNameFor = (session: ChatSession): string => {
    const folder = session.folderId ? folderById.get(session.folderId) : undefined
    return folder ? folder.name : 'No folder'
  }

  useEffect(() => {
    if (!menu) return
    const close = (event: PointerEvent) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) return
      setMenu(null)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(null) }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const openMenu = (state: MenuState, event: { clientX: number; clientY: number; currentTarget?: EventTarget | null }) => {
    setMenu(state)
    const rect = event.currentTarget instanceof HTMLElement ? event.currentTarget.getBoundingClientRect() : null
    const left = Math.max(8, Math.min(window.innerWidth - 240, rect ? rect.left : event.clientX))
    const top = Math.max(8, Math.min(window.innerHeight - 300, rect ? rect.bottom + 4 : event.clientY))
    setMenuPos({ left, top })
  }

  const copyHandoff = async () => {
    await navigator.clipboard.writeText(buildSessionHandoff(activeSession, {
      workspacePath, providerName: activeProvider?.name, model: activeProvider?.model,
      tasks, verification: lastVerification, selectedFile, checkpointFiles: latestCheckpoint?.files.length,
    }))
    setHandoffCopied(true)
    window.setTimeout(() => setHandoffCopied(false), 1800)
  }

  /** Pinned section (newest pin first), folders with their chats, and "No folder". */
  const grouped = useMemo(() => {
    const pinned = sessions
      .filter((session) => session.pinned)
      .sort((a, b) => (b.pinnedAt || b.updatedAt) - (a.pinnedAt || a.updatedAt))
    const byFolder = new Map<string, ChatSession[]>()
    const noFolder: ChatSession[] = []
    for (const session of sessions) {
      if (session.pinned) continue
      const folder = session.folderId ? folderById.get(session.folderId) : undefined
      if (folder) byFolder.set(folder.id, [...(byFolder.get(folder.id) || []), session])
      else noFolder.push(session)
    }
    for (const list of byFolder.values()) list.sort((a, b) => b.updatedAt - a.updatedAt)
    noFolder.sort((a, b) => b.updatedAt - a.updatedAt)
    return { pinned, byFolder, noFolder }
  }, [sessions, folderById])

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return []
    return sessions.filter((session) => {
      const folderName = session.folderId && folderById.get(session.folderId) ? folderById.get(session.folderId)!.name : 'No folder'
      return session.title.toLowerCase().includes(needle) ||
        folderName.toLowerCase().includes(needle) ||
        session.messages.some((message) => message.content.toLowerCase().includes(needle)) ||
        session.resume?.workspacePath?.toLowerCase().includes(needle)
    })
  }, [query, sessions, folderById])

  const open = async (id: string) => {
    await loadSession(id)
    setActivePanel('chat')
  }

  const remove = (id: string) => {
    if (window.confirm('Delete this chat from disk? This cannot be undone.')) void deleteSession(id)
  }

  const rename = (session: ChatSession) => {
    const title = window.prompt('Rename chat', session.title)
    if (title?.trim()) void renameSession(session.id, title)
  }

  const moveChat = async (id: string, folderId: string | null) => {
    setMenu(null)
    const result = await moveSession(id, folderId)
    if (result?.error) setFolderError(result.error)
  }

  const dropChat = async (folderId: string | null, event: React.DragEvent) => {
    event.preventDefault()
    const id = event.dataTransfer.getData('text/plain') || draggingId
    setDraggingId(null)
    setDragOver(null)
    if (id) await moveChat(id, folderId)
  }

  const openNewFolder = (moveSessionId?: string) => {
    setMenu(null)
    setFolderDraft('')
    setFolderError('')
    setFolderDialog({ type: 'new-folder', ...(moveSessionId ? { moveSessionId } : {}) })
  }

  const openRenameFolder = (folder: ChatFolder) => {
    setMenu(null)
    setFolderDraft(folder.name)
    setFolderError('')
    setFolderDialog({ type: 'rename-folder', id: folder.id, name: folder.name })
  }

  const openDeleteFolder = (folder: ChatFolder) => {
    setMenu(null)
    setFolderError('')
    const count = sessions.filter((session) => session.folderId === folder.id).length
    setFolderDialog({ type: 'delete-folder', id: folder.id, name: folder.name, count })
  }

  const submitFolderDialog = async () => {
    if (!folderDialog) return
    setFolderError('')
    if (folderDialog.type === 'new-folder') {
      const result = await createFolder(folderDraft)
      if (result.error) { setFolderError(result.error); return }
      if (folderDialog.moveSessionId && result.folder) {
        const moved = await moveSession(folderDialog.moveSessionId, result.folder.id)
        if (moved?.error) { setFolderError(moved.error); return }
      }
      setFolderDialog(null)
      setFolderDraft('')
      return
    }
    if (folderDialog.type === 'rename-folder') {
      const result = await renameFolder(folderDialog.id, folderDraft)
      if (result.error) { setFolderError(result.error); return }
      setFolderDialog(null)
      setFolderDraft('')
      return
    }
    const mode = folderDialog.confirmDeleteChats ? 'delete-chats' : 'keep-chats'
    const result = await deleteFolder(folderDialog.id, mode)
    if (result.error) { setFolderError(result.error); return }
    setFolderDialog(null)
  }

  const refreshTimeline = async (sessionId: string) => {
    setTimelines((prev) => ({
      ...prev,
      [sessionId]: { ...(prev[sessionId] || { open: true, status: 'ready', items: [] }), status: 'loading', error: undefined },
    }))
    try {
      const result = await window.api.listCheckpoints(sessionId)
      if (!Array.isArray(result)) {
        setTimelines((prev) => ({
          ...prev,
          [sessionId]: { ...(prev[sessionId] || { open: true, status: 'ready', items: [] }), status: 'error', items: [], error: result.error || 'Could not load checkpoints.' },
        }))
        return
      }
      setTimelines((prev) => ({
        ...prev,
        [sessionId]: { ...(prev[sessionId] || { open: true, status: 'ready', items: [] }), status: 'ready', items: result, error: undefined },
      }))
    } catch (err: any) {
      setTimelines((prev) => ({
        ...prev,
        [sessionId]: { ...(prev[sessionId] || { open: true, status: 'ready', items: [] }), status: 'error', items: [], error: err?.message || String(err) },
      }))
    }
  }

  const toggleTimeline = (sessionId: string) => {
    const existing = timelines[sessionId]
    if (existing?.open) {
      setTimelines((prev) => ({ ...prev, [sessionId]: { ...existing, open: false } }))
      return
    }
    setTimelines((prev) => ({ ...prev, [sessionId]: { ...(existing || { status: 'ready', items: [] }), open: true } }))
    void refreshTimeline(sessionId)
  }

  const toggleTimelineFiles = (sessionId: string, checkpointId: string) => {
    setTimelines((prev) => {
      const current = prev[sessionId]
      if (!current) return prev
      return {
        ...prev,
        [sessionId]: { ...current, expanded: { ...(current.expanded || {}), [checkpointId]: !current.expanded?.[checkpointId] } },
      }
    })
  }

  // Keep any open timeline current when a new checkpoint is created or finalized.
  const openTimelineIds = Object.keys(timelines).filter((id) => timelines[id].open).join(',')
  useEffect(() => {
    if (!latestCheckpoint) return
    for (const id of openTimelineIds.split(',').filter(Boolean)) void refreshTimeline(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestCheckpoint?.id, latestCheckpoint?.status])

  const restore = async (session: ChatSession, checkpoint: CheckpointSummary) => {
    if (checkpoint.workspace && workspacePath && normalizeWorkspacePath(checkpoint.workspace) !== normalizeWorkspacePath(workspacePath)) {
      setTimelines((prev) => ({
        ...prev,
        [session.id]: { ...(prev[session.id] || { open: true, status: 'ready', items: [] }), feedback: `Restore failed: open workspace ${checkpoint.workspace} before restoring this checkpoint.` },
      }))
      return
    }
    if (!window.confirm(`Restore "${checkpoint.label}" from ${new Date(checkpoint.createdAt).toLocaleString()}? ${checkpoint.files.length} file(s) return to the state before the agent edit. Restore is refused if a file changed after the agent edit.`)) return
    setTimelines((prev) => ({
      ...prev,
      [session.id]: { ...(prev[session.id] || { open: true, status: 'ready', items: [] }), restoringId: checkpoint.id, feedback: undefined },
    }))
    setBusy(session.id)
    try {
      const result = await window.api.restoreCheckpoint(session.id, checkpoint.id)
      if ('error' in result) {
        setTimelines((prev) => ({
          ...prev,
          [session.id]: { ...(prev[session.id] || { open: true, status: 'ready', items: [] }), restoringId: undefined, feedback: `Restore failed: ${result.error}` },
        }))
        return
      }
      clearRestoredCheckpoint(session.id, checkpoint.id)
      await loadSession(session.id)
      const files = await window.api.walkDirectory(result.workspace)
      setAllFiles(files)
      addMessage({
        id: `${Date.now()}-restore`,
        role: 'system',
        timestamp: Date.now(),
        content: `Restored checkpoint ${checkpoint.id}: ${result.restored.length} file(s) restored, ${result.removed.length} newly created file(s) removed${result.skipped.length ? `, ${result.skipped.length} oversized file(s) skipped` : ''}.`,
      })
      await refreshTimeline(session.id)
      setTimelines((prev) => ({
        ...prev,
        [session.id]: { ...(prev[session.id] || { open: true, status: 'ready', items: [] }), restoringId: undefined, feedback: `Restored ${checkpoint.label}: ${result.restored.length} restored, ${result.removed.length} removed${result.skipped.length ? `, ${result.skipped.length} skipped` : ''}.` },
      }))
    } catch (err: any) {
      setTimelines((prev) => ({
        ...prev,
        [session.id]: { ...(prev[session.id] || { open: true, status: 'ready', items: [] }), restoringId: undefined, feedback: `Restore failed: ${err?.message || String(err)}` },
      }))
    } finally {
      setBusy('')
    }
  }

  const importChats = async () => {
    setBusy('import')
    try {
      const result = await window.api.importConversations()
      if (!Array.isArray(result)) window.alert(`Import failed: ${result.error}`)
      else await reloadSessions()
    } finally {
      setBusy('')
    }
  }

  const renderSessionCard = (session: ChatSession) => {
    const resume = session.resume
    const timeline = timelines[session.id]
    return (
      <div
        key={session.id}
        className="card"
        data-session-id={session.id}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData('text/plain', session.id)
          event.dataTransfer.effectAllowed = 'move'
          setDraggingId(session.id)
        }}
        onDragEnd={() => { setDraggingId(null); setDragOver(null) }}
        onContextMenu={(event) => {
          event.preventDefault()
          openMenu({ type: 'chat', id: session.id }, event)
        }}
        style={{
          padding: '12px 14px', cursor: 'pointer',
          border: currentSessionId === session.id ? '1px solid var(--accent)' : '1px solid var(--border)',
          background: currentSessionId === session.id ? 'var(--accent-soft)' : 'var(--bg-secondary)',
          opacity: draggingId === session.id ? 0.6 : 1,
        }}
        onClick={() => { void open(session.id) }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              {session.pinned && <span title="Pinned">Pinned</span>}
              <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{session.title}</div>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
              {new Date(session.updatedAt).toLocaleString()} · {session.messages.length} messages
              {resume?.tasks?.length ? ` · ${resume.tasks.length} tasks` : ''}
            </div>
            {resume?.workspacePath && (
              <div title={resume.workspacePath} style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {resume.workspacePath}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, marginTop: 7, flexWrap: 'wrap' }}>
              {currentSessionId === session.id && <span className="badge badge-blue" style={{ fontSize: 10 }}>Active</span>}
              {session.recovered && <span className="badge" style={{ fontSize: 10 }}>Recovered</span>}
              {resume?.lastVerification && (
                <span className={`badge ${resume.lastVerification.ok ? 'badge-green' : ''}`} style={{ fontSize: 10 }}>
                  Last check {resume.lastVerification.ok ? 'passed' : 'failed'}
                </span>
              )}
              {timeline?.status === 'ready' && timeline.items.length > 0 && (
                <span className="badge" style={{ fontSize: 10 }}>{timeline.items.length} checkpoint{timeline.items.length === 1 ? '' : 's'}</span>
              )}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <button
              className="btn btn-sm"
              aria-label={`Chat actions for ${session.title}`}
              aria-haspopup="menu"
              aria-expanded={menu?.type === 'chat' && menu.id === session.id}
              title="Pin, move, rename or delete this chat"
              onClick={(event) => { event.stopPropagation(); openMenu(menu?.type === 'chat' && menu.id === session.id ? null : { type: 'chat', id: session.id }, event) }}
            >⋯</button>
            <button className="btn btn-sm" title="Resume this saved session" onClick={(event) => { event.stopPropagation(); void open(session.id) }}>Resume</button>
            <button className="btn btn-sm" title={session.pinned ? 'Unpin' : 'Pin'} onClick={(event) => { event.stopPropagation(); void toggleSessionPin(session.id) }}>{session.pinned ? 'Unpin' : 'Pin'}</button>
            <button className="btn btn-sm" title="Rename" onClick={(event) => { event.stopPropagation(); rename(session) }}>Rename</button>
            <button className="btn btn-sm" title="Export JSON" onClick={(event) => { event.stopPropagation(); void window.api.exportConversation(session.id, 'json') }}>Export JSON</button>
            <button className="btn btn-sm" title="Export Markdown" onClick={(event) => { event.stopPropagation(); void window.api.exportConversation(session.id, 'markdown') }}>Markdown</button>
            <button
              className="btn btn-sm"
              aria-expanded={timeline?.open === true}
              aria-label={`Checkpoint timeline for ${session.title}`}
              title="Show the agent checkpoint and undo timeline"
              onClick={(event) => { event.stopPropagation(); toggleTimeline(session.id) }}
            >
              {timeline?.open ? 'Hide timeline' : 'Checkpoint timeline'}
            </button>
            <button className="btn btn-sm" aria-label={`Delete chat ${session.title}`} title="Delete from disk" onClick={(event) => { event.stopPropagation(); remove(session.id) }} style={{ color: 'var(--error)' }}>Delete</button>
          </div>
        </div>
        {timeline?.open && (
          <div
            role="region"
            aria-label={`Checkpoint list for ${session.title}`}
            onClick={(event) => event.stopPropagation()}
            style={{ marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 8 }}
          >
            {timeline.feedback && (
              <div role="status" style={{ fontSize: 11, marginBottom: 6, color: timeline.feedback.startsWith('Restore failed') ? 'var(--error)' : 'var(--success)' }}>
                {timeline.feedback}
              </div>
            )}
            {timeline.status === 'loading' && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Loading checkpoints…</div>}
            {timeline.status === 'error' && <div role="alert" style={{ fontSize: 11, color: 'var(--error)' }}>{timeline.error}</div>}
            {timeline.status === 'ready' && timeline.items.length === 0 && (
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>No checkpoints saved for this chat yet.</div>
            )}
            {timeline.items.map((checkpoint) => {
              const filesOpen = timeline.expanded?.[checkpoint.id] === true
              const restoring = timeline.restoringId === checkpoint.id
              const pending = checkpoint.status === 'pending'
              return (
                <div key={checkpoint.id} style={{ padding: '6px 8px', borderRadius: 6, background: 'var(--bg-primary)', border: '1px solid var(--border)', marginBottom: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>{checkpoint.label}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                        {new Date(checkpoint.createdAt).toLocaleString()} · {checkpoint.files.length} file{checkpoint.files.length === 1 ? '' : 's'}
                        {pending ? ' · not finalized' : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                      <button className="btn btn-sm" aria-expanded={filesOpen} onClick={() => toggleTimelineFiles(session.id, checkpoint.id)}>
                        {filesOpen ? 'Hide files' : 'Files'}
                      </button>
                      <button
                        className="btn btn-sm"
                        disabled={restoring || busy === session.id || pending}
                        title={pending ? 'This checkpoint did not finish and cannot be restored' : 'Restore files to the state before this agent edit without overwriting later user edits'}
                        onClick={() => { void restore(session, checkpoint) }}
                      >
                        {restoring ? 'Restoring…' : 'Restore'}
                      </button>
                    </div>
                  </div>
                  {filesOpen && (
                    checkpoint.files.length > 0
                      ? <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 11, color: 'var(--text-secondary)' }}>{checkpoint.files.map((file) => <li key={file}>{file}</li>)}</ul>
                      : <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>No files recorded.</div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  const renderFolder = (folder: ChatFolder) => {
    const list = grouped.byFolder.get(folder.id) || []
    const collapsed = collapsedFolders[folder.id] === true
    const isDropTarget = dragOver === folder.id
    return (
      <section
        key={folder.id}
        aria-label={`Folder ${folder.name}`}
        data-folder-id={folder.id}
        onDragOver={(event) => { if (draggingId) { event.preventDefault(); setDragOver(folder.id) } }}
        onDragLeave={() => setDragOver((current) => (current === folder.id ? null : current))}
        onDrop={(event) => { void dropChat(folder.id, event) }}
        style={{
          border: `1px solid ${isDropTarget ? 'var(--accent)' : 'var(--border)'}`,
          borderRadius: 8,
          background: isDropTarget ? 'var(--accent-soft)' : 'transparent',
          padding: '6px 6px 8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            className="btn btn-sm"
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} folder ${folder.name}`}
            aria-expanded={!collapsed}
            onClick={() => setCollapsedFolders((prev) => ({ ...prev, [folder.id]: !collapsed }))}
            style={{ minWidth: 28 }}
          >{collapsed ? '▸' : '▾'}</button>
          {folder.pinned && <span title="Pinned folder">📌</span>}
          <strong style={{ flex: 1, minWidth: 0, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{folder.name}</strong>
          <span className="badge" style={{ fontSize: 10 }}>{list.length}</span>
          <button
            className="btn btn-sm"
            aria-label={`Folder actions for ${folder.name}`}
            aria-haspopup="menu"
            aria-expanded={menu?.type === 'folder' && menu.id === folder.id}
            title="Pin, rename or delete this folder"
            onClick={(event) => { event.stopPropagation(); openMenu(menu?.type === 'folder' && menu.id === folder.id ? null : { type: 'folder', id: folder.id }, event) }}
          >⋯</button>
        </div>
        {!collapsed && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
            {list.length === 0
              ? <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '4px 6px' }}>No chats</div>
              : list.map(renderSessionCard)}
          </div>
        )}
      </section>
    )
  }

  const menuSession = menu?.type === 'chat' ? sessions.find((session) => session.id === menu.id) || null : null
  const menuFolder = menu?.type === 'folder' ? folders.find((folder) => folder.id === menu.id) || null : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="panel-header">
        <h2>Sessions</h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{sessions.length} saved locally</span>
          <button className="btn btn-sm" onClick={() => openNewFolder()} disabled={foldersReadOnly} title="Create a chat folder">New folder</button>
          <button className="btn btn-sm" onClick={importChats} disabled={busy === 'import'} title="Import chats">Import</button>
          <button className="btn btn-sm btn-primary" onClick={() => { void newChat(); setActivePanel('chat') }}>New chat</button>
        </div>
      </div>

      <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
        <input
          className="input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search titles, messages, folders, or workspace paths"
          aria-label="Search saved chats"
        />
      </div>

      {(foldersReadOnly || foldersError) && (
        <div role="alert" data-testid="folder-store-error" style={{ margin: '8px 14px 0', padding: '8px 10px', borderRadius: 6, border: '1px solid var(--error)', color: 'var(--error)', fontSize: 12 }}>
          {foldersError || 'Chat folders are read-only. Folder changes are disabled to protect your data.'}
        </div>
      )}

      <div className="card" style={{ margin: '10px 14px 4px', padding: '10px 12px' }} aria-label="Current session status">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <strong style={{ fontSize: 12 }}>Current session context</strong>
          <button className="btn btn-sm" onClick={() => { void copyHandoff() }} title="Copy a local handoff summary without secrets">
            {handoffCopied ? 'Copied' : 'Copy handoff'}
          </button>
        </div>
        <div style={{ display: 'grid', gap: 3, marginTop: 7, fontSize: 11, color: 'var(--text-secondary)' }}>
          {statusSummary.map((line) => <div key={line}>{line}</div>)}
        </div>
      </div>

      <div className="panel-body" style={{ flex: 1, overflowY: 'auto' }}>
        {query.trim() ? (
          shown.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state-text">No chats match this search</div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} aria-label="Search results across folders">
              {shown.map((session) => (
                <div key={`search-${session.id}`}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', margin: '0 4px 3px' }}>
                    {session.pinned && <span className="badge badge-blue" style={{ fontSize: 10 }}>Pinned</span>}
                    <span className="badge" data-testid={`search-folder-${session.id}`} style={{ fontSize: 10 }}>{folderNameFor(session)}</span>
                  </div>
                  {renderSessionCard(session)}
                </div>
              ))}
            </div>
          )
        ) : sessions.length === 0 && folders.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-text">No saved chats</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'center', lineHeight: 1.6 }}>
              Chats and their working state are saved automatically on this machine.
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {grouped.pinned.length > 0 && (
              <section aria-label="Pinned chats">
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.4, padding: '0 4px 4px' }}>Pinned</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{grouped.pinned.map(renderSessionCard)}</div>
              </section>
            )}
            {orderedFolders.map(renderFolder)}
            <section
              aria-label="No folder"
              data-folder-id={NO_FOLDER}
              onDragOver={(event) => { if (draggingId) { event.preventDefault(); setDragOver(NO_FOLDER) } }}
              onDragLeave={() => setDragOver((current) => (current === NO_FOLDER ? null : current))}
              onDrop={(event) => { void dropChat(null, event) }}
              style={{
                border: `1px solid ${dragOver === NO_FOLDER ? 'var(--accent)' : 'var(--border)'}`,
                borderRadius: 8,
                padding: '6px 6px 8px',
                background: dragOver === NO_FOLDER ? 'var(--accent-soft)' : 'transparent',
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.4, padding: '0 4px 4px' }}>No folder</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {grouped.noFolder.length === 0
                  ? <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '4px 6px' }}>No chats</div>
                  : grouped.noFolder.map(renderSessionCard)}
              </div>
            </section>
          </div>
        )}
      </div>

      {menu && (menuSession || menuFolder) && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={menuSession ? `Actions for ${menuSession.title}` : `Actions for folder ${menuFolder!.name}`}
          className="vd-folder-menu"
          style={{
            position: 'fixed', left: menuPos.left, top: menuPos.top, zIndex: 1000,
            minWidth: 210, maxHeight: 320, overflowY: 'auto', padding: 6,
            background: 'var(--bg-primary)', border: '1px solid var(--border)', borderRadius: 8,
            display: 'grid', gap: 2,
          }}
          onClick={(event) => event.stopPropagation()}
        >
          {menuSession && (
            <>
              <button role="menuitem" className="btn btn-sm" onClick={() => { setMenu(null); void toggleSessionPin(menuSession.id) }}>{menuSession.pinned ? 'Unpin' : 'Pin'}</button>
              <div role="group" aria-label="Move to folder" style={{ display: 'grid', gap: 2 }}>
                <div style={{ fontSize: 10, color: 'var(--text-muted)', padding: '2px 4px' }}>Move to folder</div>
                {orderedFolders.map((folder) => (
                  <button
                    key={folder.id}
                    role="menuitem"
                    className="btn btn-sm"
                    disabled={menuSession.folderId === folder.id}
                    onClick={() => { void moveChat(menuSession.id, folder.id) }}
                  >Move to {folder.name}</button>
                ))}
                <button role="menuitem" className="btn btn-sm" disabled={!menuSession.folderId} onClick={() => { void moveChat(menuSession.id, null) }}>Move to No folder</button>
              </div>
              <button role="menuitem" className="btn btn-sm" disabled={foldersReadOnly} onClick={() => openNewFolder(menuSession.id)}>New folder…</button>
              <button role="menuitem" className="btn btn-sm" onClick={() => { setMenu(null); rename(menuSession) }}>Rename</button>
              <button role="menuitem" className="btn btn-sm" style={{ color: 'var(--error)' }} onClick={() => { setMenu(null); remove(menuSession.id) }}>Delete</button>
            </>
          )}
          {menuFolder && (
            <>
              <button role="menuitem" className="btn btn-sm" disabled={foldersReadOnly} onClick={() => { setMenu(null); void toggleFolderPin(menuFolder.id) }}>{menuFolder.pinned ? 'Unpin folder' : 'Pin folder'}</button>
              <button role="menuitem" className="btn btn-sm" disabled={foldersReadOnly} onClick={() => openNewFolder()}>New folder…</button>
              <button role="menuitem" className="btn btn-sm" disabled={foldersReadOnly} onClick={() => openRenameFolder(menuFolder)}>Rename</button>
              <button role="menuitem" className="btn btn-sm" style={{ color: 'var(--error)' }} disabled={foldersReadOnly} onClick={() => openDeleteFolder(menuFolder)}>Delete</button>
            </>
          )}
        </div>
      )}

      {folderDialog && (
        <div className="vd-dialog-backdrop" onClick={() => setFolderDialog(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={folderDialog.type === 'new-folder' ? 'New folder' : folderDialog.type === 'rename-folder' ? `Rename folder ${folderDialog.name}` : `Delete folder ${folderDialog.name}`}
            onClick={(event) => event.stopPropagation()}
            style={{ width: 380, maxWidth: '90vw', padding: 16, borderRadius: 10, background: 'var(--bg-primary)', border: '1px solid var(--border)', display: 'grid', gap: 10 }}
          >
            {folderDialog.type === 'delete-folder' ? (
              folderDialog.confirmDeleteChats ? (
                <>
                  <strong>Delete folder and its chats</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    This deletes folder “{folderDialog.name}” and {folderDialog.count} chat{folderDialog.count === 1 ? '' : 's'}. This cannot be undone.
                  </div>
                  {folderError && <div role="alert" style={{ fontSize: 12, color: 'var(--error)' }}>{folderError}</div>}
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                    <button className="btn btn-sm" onClick={() => setFolderDialog({ type: 'delete-folder', id: folderDialog.id, name: folderDialog.name, count: folderDialog.count })}>Cancel</button>
                    <button className="btn btn-sm btn-error" onClick={() => { void submitFolderDialog() }}>Delete folder and chats</button>
                  </div>
                </>
              ) : (
                <>
                  <strong>Delete folder “{folderDialog.name}”?</strong>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    The default moves its {folderDialog.count} chat{folderDialog.count === 1 ? '' : 's'} to “No folder”. You can also delete the folder and its chats.
                  </div>
                  {folderError && <div role="alert" style={{ fontSize: 12, color: 'var(--error)' }}>{folderError}</div>}
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                    <button className="btn btn-sm" onClick={() => setFolderDialog(null)}>Cancel</button>
                    <button className="btn btn-sm" style={{ color: 'var(--error)' }} onClick={() => setFolderDialog({ type: 'delete-folder', id: folderDialog.id, name: folderDialog.name, count: folderDialog.count, confirmDeleteChats: true })}>Delete folder and its chats</button>
                    <button className="btn btn-sm btn-primary" onClick={() => { void submitFolderDialog() }}>Delete folder and keep chats</button>
                  </div>
                </>
              )
            ) : (
              <>
                <strong>{folderDialog.type === 'new-folder' ? 'New folder' : `Rename folder “${folderDialog.name}”`}</strong>
                <input
                  className="input"
                  aria-label="Folder name"
                  value={folderDraft}
                  maxLength={80}
                  autoFocus
                  onChange={(event) => setFolderDraft(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void submitFolderDialog() } }}
                  placeholder="Folder name (1-80 characters)"
                />
                {folderError && <div role="alert" style={{ fontSize: 12, color: 'var(--error)' }}>{folderError}</div>}
                <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                  <button className="btn btn-sm" onClick={() => setFolderDialog(null)}>Cancel</button>
                  <button className="btn btn-sm btn-primary" onClick={() => { void submitFolderDialog() }}>{folderDialog.type === 'new-folder' ? 'Create' : 'Save'}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
