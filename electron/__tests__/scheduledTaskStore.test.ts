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
  it('normalizes interval bounds and disabled tasks', () => { const task = sanitizeTask({ frequency: 'every-hours', hours: 99, enabled: false }); expect(task.frequency).toBe('every-hours'); expect(task.hours).toBe(24); expect(task.enabled).toBe(false) })
  it('defaults unknown frequency to daily', () => { expect(sanitizeTask({ frequency: 'unknown' as any }).frequency).toBe('daily') })
  it('uses the configured interval for due checks', () => { const now = Date.now(); const task = { id: 'x', ...sanitizeTask({ frequency: 'every-hours', hours: 2, enabled: true }), createdAt: now - 7_200_001, updatedAt: now, runs: [] }; expect(dueAt(task, now)).toBe(true) })
  it('preserves an empty task list when the file is absent', async () => { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-scheduled-')); expect((await loadScheduledState(root)).tasks).toEqual([]) })
})
