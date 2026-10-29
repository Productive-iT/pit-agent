import { useMemo, useState } from 'react'
import { useStore } from '../store'
import { APP_NAME, APP_VERSION } from '../lib/brand'

type WorkspaceSidebarProps = {
  collapsed: boolean
  onToggle: () => void
  onSettings: () => void
  onHelp: () => void
  onShortcuts: () => void
}

function basename(path: string): string { return path.split(/[\\/]/).filter(Boolean).pop() || path }
function relativeTime(value?: number): string {
  if (!value) return ''
  const seconds = Math.max(0, Math.round((Date.now() - value) / 1000))
  if (seconds < 60) return 'now'
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h`
  return `${Math.round(seconds / 86400)}d`
}

export default function WorkspaceSidebar({ collapsed, onToggle, onSettings }: WorkspaceSidebarProps) {
  const { activePanel, setActivePanel, workspacePath, sessions, newChat, loadSession } = useStore()
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [search, setSearch] = useState('')
  const projectGroups = useMemo(() => {
    const groups = new Map<string, typeof sessions>()
    const needle = search.trim().toLocaleLowerCase()
    sessions.slice(0, 30).forEach((session) => {
      if (needle && !session.title.toLocaleLowerCase().includes(needle)) return
      const key = session.resume?.workspacePath ? basename(session.resume.workspacePath) : 'Personal'
      groups.set(key, [...(groups.get(key) || []), session])
    })
    return [...groups.entries()]
  }, [sessions, search])

  if (collapsed) {
    return <aside className="vd-workspace-sidebar vd-workspace-sidebar-collapsed" aria-label="Collapsed workspace sidebar">
      <button className="vd-sidebar-expand" aria-label="Expand workspace sidebar" title="Expand sidebar" onClick={onToggle}>&gt;</button>
    </aside>
  }

  return <aside className="vd-workspace-sidebar" aria-label="Workspace navigation">
    <div className="vd-sidebar-header">
      <div className="vd-sidebar-heading"><div className="vd-sidebar-title">PIT Agent</div></div>
      <button className="vd-icon-button" aria-label="Collapse workspace sidebar" title="Collapse sidebar" onClick={onToggle}>&lt;</button>
    </div>
    <label className="vd-sidebar-search"><span aria-hidden="true">?</span><input aria-label="Search workspace" placeholder="Search chats and repositories" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
    <button className="vd-new-chat" onClick={() => { void newChat(); setActivePanel('chat') }}><span aria-hidden="true">+</span><span>New Chat</span><kbd>Ctrl+N</kbd></button>
    <div className="vd-sidebar-section">
      <button className={`vd-sidebar-link ${activePanel === 'tasks' ? 'active' : ''}`} onClick={() => setActivePanel('tasks')}><span aria-hidden="true">T</span><span>Tasks</span></button>
      <button aria-label="Customize / Settings" className={`vd-sidebar-link ${activePanel === 'settings' ? 'active' : ''}`} onClick={onSettings}><span aria-hidden="true">S</span><span>Customize / Settings</span></button>
    </div>
    {projectGroups.length > 0 && <div className="vd-sidebar-section">
      <button className="vd-section-toggle" onClick={() => setProjectsOpen((value) => !value)} aria-expanded={projectsOpen}><span>{projectsOpen ? '-' : '+'} Projects</span><span className="vd-count">{projectGroups.length}</span></button>
      {projectsOpen && projectGroups.map(([project, projectSessions]) => <div key={project} className="vd-project-group">
        <div className="vd-project-name"><span aria-hidden="true">R</span><span>{project}</span></div>
        {projectSessions.slice(0, 6).map((session) => <button key={session.id} className={`vd-session-row ${useStore.getState().currentSessionId === session.id ? 'active' : ''}`} onClick={() => { void loadSession(session.id); setActivePanel('chat') }} title={session.title}>
          <span aria-hidden="true">-</span><span className="vd-session-title">{session.title}</span><time>{relativeTime(session.updatedAt || session.createdAt)}</time>
        </button>)}
      </div>)}
    </div>}
    <div className="vd-sidebar-section" aria-label="Repositories">
      <div className="vd-section-label">Repositories</div>
      {workspacePath ? <button className="vd-sidebar-link active" onClick={() => setActivePanel('chat')}><span aria-hidden="true">R</span><span>{basename(workspacePath)}</span></button> : <div className="vd-sidebar-empty">No repositories open.</div>}
    </div>
    <div className="vd-sidebar-footer"><span className="vd-sidebar-footer-label">{APP_NAME} · v{APP_VERSION}</span></div>
  </aside>
}
