import { useState } from 'react'
import { useStore } from '../store'
import { createBackgroundAgent, stopBackgroundAgent, updateBackgroundAgent, type BackgroundAgent } from '../lib/parallelAgents'

export default function BackgroundAgentsPanel() {
  const { workspacePath, settings } = useStore((state) => ({ workspacePath: state.workspacePath, settings: state.settings }))
  const [role, setRole] = useState('Reviewer')
  const [agents, setAgents] = useState<BackgroundAgent[]>([])
  const [message, setMessage] = useState('')

  const start = async () => {
    if (!workspacePath) { setMessage('Open a workspace before starting a background agent.'); return }
    const id = `agent-${Date.now().toString(36)}`
    const target = `${workspacePath}\\.pit-agent-worktrees\\${id}`
    const agent = createBackgroundAgent(role, target, Date.now(), id)
    setAgents((current) => [...current, agent])
    const result = await window.api.gitCreateWorktree(workspacePath, agent.branch)
    if ('error' in result) {
      setAgents((current) => updateBackgroundAgent(current, agent.id, { status: 'failed', error: result.error }))
      setMessage(result.error)
      return
    }
    setAgents((current) => updateBackgroundAgent(current, agent.id, { status: 'ready', worktreePath: result.path || target }))
    setMessage(`${agent.role} worktree is ready. Agent execution is opt-in.`)
  }

  const cancel = async (agent: BackgroundAgent) => {
    const result = await window.api.gitRemoveWorktree(workspacePath, agent.worktreePath)
    if ('error' in result) { setMessage(result.error); return }
    setAgents((current) => stopBackgroundAgent(current, agent.id))
  }

  const run = async (agent: BackgroundAgent) => {
    const provider = settings.providers.find((item) => item.id === settings.activeProvider)
    if (!provider) { setMessage('Choose a model provider before starting a background agent.'); return }
    setAgents((current) => updateBackgroundAgent(current, agent.id, { status: 'running' }))
    try {
      const result = await window.api.aiChat({
        provider: provider.id,
        apiKey: provider.apiKey,
        baseUrl: provider.baseUrl,
        model: provider.model,
        messages: [{ role: 'system', content: `You are the ${agent.role} specialist working in the isolated workspace ${agent.worktreePath}. Analyze the task and report a concise plan. Do not claim files changed unless a tool result proves it.` }],
        stream: false,
        modelBudget: settings.teamTokenBudget || 'balanced',
      })
      if ('error' in result) setAgents((current) => updateBackgroundAgent(current, agent.id, { status: 'failed', error: result.error }))
      else setAgents((current) => updateBackgroundAgent(current, agent.id, { status: 'completed' }))
    } catch (error: any) {
      setAgents((current) => updateBackgroundAgent(current, agent.id, { status: 'failed', error: error?.message || 'Agent failed' }))
    }
  }

  return (
    <section className="panel-body" aria-label="Background agents" style={{ height: '100%', overflow: 'auto' }}>
      <div className="panel-header" style={{ margin: '-14px -14px 12px' }}><h2>Background agents</h2><span className="badge">Separate worktrees</span></div>
      <p style={{ color: 'var(--text-secondary)', fontSize: 12 }}>Prepare isolated workspaces for parallel roles. Nothing runs or writes until you explicitly start work in that workspace.</p>
      <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
        <input className="input" aria-label="Agent role" value={role} onChange={(event) => setRole(event.target.value)} placeholder="Agent role" />
        <button className="btn btn-primary" onClick={() => { void start() }} disabled={!role.trim()}>Prepare worktree</button>
      </div>
      {message && <div className="card" role="status" style={{ marginBottom: 10 }}>{message}</div>}
      {agents.length === 0 ? <div className="empty-state"><div className="empty-state-text">No background agents</div></div> : (
        <div style={{ display: 'grid', gap: 8 }}>
          {agents.map((agent) => (
            <div className="card" key={agent.id}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><strong>{agent.role}</strong><span className="badge">{agent.status}</span></div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 5 }}>{agent.branch}</div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3, overflowWrap: 'anywhere' }}>{agent.worktreePath}</div>
              {agent.error && <div style={{ color: 'var(--error)', fontSize: 11, marginTop: 5 }}>{agent.error}</div>}
              {agent.status === 'ready' && <button className="btn btn-sm btn-primary" style={{ marginTop: 8, marginRight: 5 }} onClick={() => { void run(agent) }}>Start agent</button>}
              {!['stopped', 'completed', 'failed'].includes(agent.status) && <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => { void cancel(agent) }}>Stop and remove worktree</button>}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
