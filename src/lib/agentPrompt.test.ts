/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
import { describe, expect, it, vi } from 'vitest'
import { buildAgentContext, buildAgentSystemPrompt, lastUserMessageContent, loadMemoryNotes } from './agentPrompt'
import type { ChatMessage } from '../types'

const message = (id: number, role: ChatMessage['role'], content: string): ChatMessage => ({ id: `m-${id}`, role, content, timestamp: id })

describe('shared agent prompt builder', () => {
  it('combines project notes with memory notes and the conversation summary', () => {
    const messages = Array.from({ length: 21 }, (_, index) => message(index, index % 2 === 0 ? 'user' : 'assistant', index === 0 ? 'First old request' : `Message ${index}`))
    const context = buildAgentContext({
      workspacePath: '/repo',
      projectNotes: 'Pinned note.',
      memoryNotes: 'Remember the release checklist.',
      messages,
      pinnedSummary: 'Pinned conversation summary',
      projectMemory: 'Project memory text',
      projectRules: 'AGENTS rule text',
      latestCheckpoint: { id: 'c1', sessionId: 's1', createdAt: 1, label: 'Before edit', files: ['a.ts'] },
      lastVerification: { command: 'npm test', ok: true, timestamp: 2, summary: '1 passed' },
      tasks: [{ id: 't1', title: 'Fix preview', status: 'running', steps: [], createdAt: 1 }],
      toolExecutions: [{ name: 'read_file', ok: true, timestamp: 3, argsSummary: 'a.ts', resultSummary: 'read 1 line' }],
    })

    expect(context).toContain('Pinned note.')
    expect(context).toContain('Remember the release checklist.')
    expect(context).toContain('Earlier conversation (1 messages summarized locally):')
    expect(context).toContain('First old request')
    expect(context).toContain('Pinned conversation summary')
    expect(context).toContain('Project memory text')
    expect(context).toContain('AGENTS rule text')
    expect(context).toContain('Latest recovery checkpoint: Before edit (a.ts)')
    expect(context).toContain('Last verification: passed npm test')
    expect(context).toContain('Task state:\n- running: Fix preview')
    expect(context).toContain('Recent tool outcomes:\n- OK read_file: read 1 line')
  })

  it('keeps each note once when project notes already contain memory notes', () => {
    const context = buildAgentContext({
      workspacePath: '/repo',
      projectNotes: 'Use pnpm.\n\nGlobal rule note.\n\nUse pnpm.\n\nPinned project note.',
      memoryNotes: 'Use pnpm.\n\nNo secrets.',
      messages: [],
    })

    expect(context.match(/Use pnpm\./g)).toHaveLength(1)
    expect(context.match(/No secrets\./g)).toHaveLength(1)
    expect(context).toContain('Global rule note.')
    expect(context).toContain('Pinned project note.')
  })

  it('builds the system prompt with settings and persona from the same context', () => {
    const input = {
      workspacePath: '/repo',
      messages: [],
      planMode: true,
      settings: { customRules: 'Use tabs.', responseEffort: 'high' as const, strictGrounding: true },
      persona: { name: 'Risk reviewer', instructions: 'Lead with risk.' },
    }
    const { context, systemPrompt } = buildAgentSystemPrompt(input)

    expect(context).toBe(buildAgentContext(input))
    expect(systemPrompt).toContain('Plan Mode is ON')
    expect(systemPrompt).toContain(`## Context\n${context}`)
    expect(systemPrompt).toContain('Response effort: high.')
    expect(systemPrompt).toContain('Strict grounding (enabled)')
    expect(systemPrompt).toContain('## User rules\nUse tabs.')
    expect(systemPrompt).toContain('## Persona: Risk reviewer\nLead with risk.')
  })

  it('loads memory notes only when memory is enabled and finds the latest user message', async () => {
    const search = vi.mocked(window.api.memorySearch)
    search.mockReset().mockResolvedValue([
      { id: 'm1', scope: 'workspace', content: 'Use pnpm.', createdAt: 1, updatedAt: 1 },
      { id: 'm2', scope: 'global', content: 'No secrets.', createdAt: 2, updatedAt: 2 },
    ])
    const messages = [message(1, 'user', 'First'), message(2, 'assistant', 'Reply'), message(3, 'user', 'Latest request')]

    expect(lastUserMessageContent(messages)).toBe('Latest request')
    expect(lastUserMessageContent([])).toBe('')
    expect(await loadMemoryNotes(false, 'Latest request', '/repo')).toBe('')
    expect(search).not.toHaveBeenCalled()
    expect(await loadMemoryNotes(true, 'Latest request', '/repo')).toBe('Use pnpm.\n\nNo secrets.')
    expect(search).toHaveBeenCalledWith('Latest request', '/repo')
    search.mockResolvedValueOnce([])
    expect(await loadMemoryNotes(true, 'Latest request', '/repo')).toBe('')
  })
})
