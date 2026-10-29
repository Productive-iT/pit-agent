import { describe, expect, it } from 'vitest'
import { activeBackgroundAgents, createBackgroundAgent, stopBackgroundAgent, updateBackgroundAgent } from './parallelAgents'

describe('parallel background agent lifecycle', () => {
  it('gives every role a separate deterministic branch and worktree', () => {
    const first = createBackgroundAgent('Tests', 'C:/workspace/.pit-agent-worktrees/agent-a', 10, 'agent-a')
    const second = createBackgroundAgent('Docs', 'C:/workspace/.pit-agent-worktrees/agent-b', 11, 'agent-b')
    expect(first.branch).not.toBe(second.branch)
    expect(first.worktreePath).not.toBe(second.worktreePath)
    expect(first.status).toBe('queued')
  })

  it('supports ready, running and cancellation without deleting history', () => {
    const agent = createBackgroundAgent('review', 'C:/wt', 1, 'a')
    const ready = updateBackgroundAgent([agent], 'a', { status: 'ready' })
    const running = updateBackgroundAgent(ready, 'a', { status: 'running' })
    const stopped = stopBackgroundAgent(running, 'a')
    expect(stopped[0].status).toBe('stopped')
    expect(activeBackgroundAgents(stopped)).toEqual([])
    expect(stopped[0].worktreePath).toBe('C:/wt')
  })
})
