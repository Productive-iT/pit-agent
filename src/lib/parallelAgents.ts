export type BackgroundAgentStatus = 'queued' | 'ready' | 'running' | 'stopped' | 'completed' | 'failed'

export interface BackgroundAgent {
  id: string
  role: string
  branch: string
  worktreePath: string
  status: BackgroundAgentStatus
  createdAt: number
  error?: string
}

export function createBackgroundAgent(role: string, worktreePath: string, now = Date.now(), id = `agent-${now.toString(36)}`): BackgroundAgent {
  const cleanRole = role.trim().replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 60) || 'specialist'
  return {
    id,
    role: cleanRole,
    branch: `agent/${id}`,
    worktreePath,
    status: 'queued',
    createdAt: now,
  }
}

export function updateBackgroundAgent(agents: BackgroundAgent[], id: string, update: Partial<Pick<BackgroundAgent, 'status' | 'error' | 'worktreePath'>>): BackgroundAgent[] {
  return agents.map((agent) => agent.id === id ? { ...agent, ...update } : agent)
}

export function stopBackgroundAgent(agents: BackgroundAgent[], id: string): BackgroundAgent[] {
  return updateBackgroundAgent(agents, id, { status: 'stopped', error: undefined })
}

export function activeBackgroundAgents(agents: BackgroundAgent[]): BackgroundAgent[] {
  return agents.filter((agent) => !['stopped', 'completed', 'failed'].includes(agent.status))
}
