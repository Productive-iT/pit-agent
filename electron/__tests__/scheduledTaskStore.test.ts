import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { dueAt, loadScheduledState, markMissedRuns, sanitizeTask, saveScheduledState } from '../scheduledTaskStore'

describe('scheduled task store', () => {
  it('is off by default and redacts prompt secrets', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-scheduled-'))
    const initial = await loadScheduledState(root)
    expect(initial.config.enabled).toBe(false)
    expect(sanitizeTask({ prompt: 'send sk-test-secret now' }).prompt).toContain('[redacted]')
  })
  it('records missed runs without replaying them', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-scheduled-')); const now = Date.now()
    const task = { id: 'task-1', ...sanitizeTask({ name: 'Daily', frequency: 'daily', prompt: 'check status', enabled: true }), createdAt: now - 90_000_000, updatedAt: now - 90_000_000, runs: [] }
    await saveScheduledState(root, { config: { enabled: true, maxRunsPerHour: 10 }, tasks: [task] }); const state = await markMissedRuns(root, now)
    expect(state.tasks[0].runs[0].status).toBe('missed'); expect(dueAt(state.tasks[0], now)).toBe(false)
  })
})
