/** Local conversation history, resume state, export, and checkpoint timeline. */
import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store'
import type { ChatSession, CheckpointSummary } from '../types'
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

export default function SessionsPanel() {
  const {
    sessions, loadSession, deleteSession, currentSessionId, newChat, setActivePanel,
    renameSession, toggleSessionPin, reloadSessions, addMessage, setAllFiles,
    workspacePath, tasks, lastVerification, settings, selectedFile, latestCheckpoint,
    clearRestoredCheckpoint,
  } = useStore()
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState('')
  const [handoffCopied, setHandoffCopied] = useState(false)
  const [timelines, setTimelines] = useState<Record<string, TimelineState>>({})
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

  const copyHandoff = async () => {
    await navigator.clipboard.writeText(buildSessionHandoff(activeSession, {
      workspacePath, providerName: activeProvider?.name, model: activeProvider?.model,
      tasks, verification: lastVerification, selectedFile, checkpointFiles: latestCheckpoint?.files.length,
    }))
    setHandoffCopied(true)
    window.setTimeout(() => setHandoffCopied(false), 1800)
  }

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return sessions
    return sessions.filter((session) =>
      session.title.toLowerCase().includes(needle) ||
      session.messages.some((message) => message.content.toLowerCase().includes(needle)) ||
      session.resume?.workspacePath?.toLowerCase().includes(needle)
    )
  }, [query, sessions])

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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="panel-header">
        <h2>Sessions</h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{sessions.length} saved locally</span>
          <button className="btn btn-sm" onClick={importChats} disabled={busy === 'import'} title="Import chats">Import</button>
          <button className="btn btn-sm btn-primary" onClick={() => { void newChat(); setActivePanel('chat') }}>New chat</button>
        </div>
      </div>

      <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
        <input
          className="input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search titles, messages, or workspace paths"
          aria-label="Search saved chats"
        />
      </div>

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
        {shown.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-text">{sessions.length ? 'No chats match this search' : 'No saved chats'}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'center', lineHeight: 1.6 }}>
              Chats and their working state are saved automatically on this machine.
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {shown.map((session) => {
              const resume = session.resume
              const timeline = timelines[session.id]
              return (
                <div
                  key={session.id}
                  className="card"
                  style={{
                    padding: '12px 14px', cursor: 'pointer',
                    border: currentSessionId === session.id ? '1px solid var(--accent)' : '1px solid var(--border)',
                    background: currentSessionId === session.id ? 'var(--accent-soft)' : 'var(--bg-secondary)',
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
                      <button className="btn btn-sm" title="Resume this saved session" onClick={(event) => { event.stopPropagation(); void open(session.id) }}>Resume</button>
                      <button className="btn btn-sm" title={session.pinned ? 'Unpin' : 'Pin'} onClick={(event) => { event.stopPropagation(); void toggleSessionPin(session.id) }}>Pin</button>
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
            })}
          </div>
        )}
      </div>
    </div>
  )
}
