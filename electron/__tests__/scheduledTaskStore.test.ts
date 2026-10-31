import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { addSkippedRun, completeRun, createPendingRun, dueAt, loadScheduledState, markMissedRuns, periodMs, recentRunCount, sanitizeTask, saveScheduledState, type ScheduledTask } from '../scheduledTaskStore'

describe('scheduled task store', () => {
  it('is off by default and redacts prompt secrets', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-scheduled-'))
    const initial = await loadScheduledState(root)
    expect(initial.config.enabled).toBe(false)
    expect(sanitizeTask({ prompt: 'send sk-test-secret now' }).prompt).toContain('[redacted-token]')
    const safe = sanitizeTask({ prompt: 'Bearer abcdefghijklmnop KEY=secret -----BEGIN PRIVATE KEY----- abc -----END PRIVATE KEY-----' }).prompt
    expect(safe).not.toContain('abcdefghijklmnop'); expect(safe).not.toContain('-----BEGIN PRIVATE KEY-----')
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
  it('recovers pending approval and a due run once on restart', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-scheduled-')); const now = 10_000_000
    const task: ScheduledTask = { id: 'restart', ...sanitizeTask({ frequency: 'every-hours', hours: 1, enabled: true, prompt: 'check' }), createdAt: now - 7_200_000, updatedAt: now, runs: [] }
    task.runs.push(createPendingRun(task, now - 100))
    await saveScheduledState(root, { config: { enabled: true, maxRunsPerHour: 10 }, tasks: [task] })
    const recovered = await markMissedRuns(root, now)
    expect(recovered.tasks[0].runs.map((run) => run.status)).toEqual(['missed', 'missed'])
    const again = await markMissedRuns(root, now + 1)
    expect(again.tasks[0].runs).toHaveLength(2)
  })
  it('counts only active runs for the hourly cap and completes them safely', () => {
    const now = 10_000_000; const task: ScheduledTask = { id: 'cap', ...sanitizeTask({ enabled: true }), createdAt: now, updatedAt: now, runs: [] }
    task.runs.push({ id: 'a', startedAt: now - 1, status: 'pending' }, { id: 'b', startedAt: now - 2, status: 'completed' }, { id: 'c', startedAt: now - 3, status: 'failed' }, { id: 'd', startedAt: now - 4, status: 'missed' })
    expect(recentRunCount(task, now)).toBe(3); expect(completeRun(task, 'a', 'failed', 'denied')).toBe(true); expect(task.runs[0].detail).toBe('denied')
  })
  it('uses daily cadence', () => { const now = 20_000_000; const task = { id: 'd', ...sanitizeTask({ frequency: 'daily' }), createdAt: now, updatedAt: now, runs: [] } as ScheduledTask; expect(periodMs(task)).toBe(86_400_000) })
  it('uses weekdays cadence as one day', () => { const now = 20_000_000; const task = { id: 'w', ...sanitizeTask({ frequency: 'weekdays' }), createdAt: now, updatedAt: now, runs: [] } as ScheduledTask; expect(periodMs(task)).toBe(86_400_000) })
  it('clamps every-hours cadence to one hour', () => { const now = 20_000_000; const task = { id: 'h', ...sanitizeTask({ frequency: 'every-hours', hours: 1 }), createdAt: now, updatedAt: now, runs: [] } as ScheduledTask; expect(periodMs(task)).toBe(3_600_000) })
  it('does not report a task due before its interval', () => { const now = 20_000_000; const task = { id: 'n', ...sanitizeTask({ frequency: 'daily', enabled: true }), createdAt: now, updatedAt: now, runs: [] } as ScheduledTask; expect(dueAt(task, now + 86_399_999)).toBe(false) })
  it('reports a task due at the exact boundary', () => { const now = 20_000_000; const task = { id: 'b', ...sanitizeTask({ frequency: 'daily', enabled: true }), createdAt: now, updatedAt: now, runs: [] } as ScheduledTask; expect(dueAt(task, now + 86_400_000)).toBe(true) })
  it('redacts skipped run details', () => { const now = 20_000_000; const task = { id: 's', ...sanitizeTask({ enabled: true }), createdAt: now, updatedAt: now, runs: [] } as ScheduledTask; const run = addSkippedRun(task, now, 'Bearer abcdefghijklmnop KEY=secret'); expect(run.status).toBe('skipped'); expect(run.detail).not.toContain('abcdefghijklmnop'); expect(run.detail).not.toContain('secret') })
  it('returns false when completing an unknown run', () => { const task = { id: 'm', ...sanitizeTask({}), createdAt: 1, updatedAt: 1, runs: [] } as ScheduledTask; expect(completeRun(task, 'missing', 'failed', 'no-op')).toBe(false) })
  it('bounds task names and prompts', () => { const task = sanitizeTask({ name: 'x'.repeat(300), prompt: 'y'.repeat(5000) }); expect(task.name.length).toBeLessThanOrEqual(120); expect(task.prompt.length).toBeLessThanOrEqual(4000) })
  it('keeps skipped runs out of the hourly cap', () => { const now = 20_000_000; const task = { id: 'k', ...sanitizeTask({ enabled: true }), createdAt: now, updatedAt: now, runs: [] } as ScheduledTask; addSkippedRun(task, now, 'cap'); expect(recentRunCount(task, now)).toBe(0) })
  it('does not recover disabled tasks as missed', async () => { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-scheduled-')); const now = 20_000_000; const task = { id: 'off', ...sanitizeTask({ enabled: false }), createdAt: now - 86_400_001, updatedAt: now, runs: [] } as ScheduledTask; await saveScheduledState(root, { config: { enabled: true, maxRunsPerHour: 10 }, tasks: [task] }); const state = await markMissedRuns(root, now); expect(state.tasks[0].runs).toHaveLength(0) })
})
