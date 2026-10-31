import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { redactWorkspaceContext } from './workspaceRules'

export type ScheduledFrequency = 'daily' | 'weekdays' | 'every-hours'
export type ScheduledRunStatus = 'pending' | 'missed' | 'completed' | 'failed' | 'skipped'
export type ScheduledRun = { id: string; startedAt: number; status: ScheduledRunStatus; detail?: string; dueAt?: number }
export type ScheduledTask = { id: string; name: string; frequency: ScheduledFrequency; hours?: number; prompt: string; enabled: boolean; createdAt: number; updatedAt: number; lastDueAt?: number; runs: ScheduledRun[] }
export type ScheduledConfig = { enabled: boolean; maxRunsPerHour: number }
export type ScheduledState = { config: ScheduledConfig; tasks: ScheduledTask[] }
export type Clock = () => number

const file = (base: string) => path.join(base, 'scheduled-tasks.json')
const nowClock: Clock = () => Date.now()

export async function loadScheduledState(base: string): Promise<ScheduledState> {
  try {
    const value = JSON.parse(await fs.readFile(file(base), 'utf8')) as Partial<ScheduledState>
    return {
      config: { enabled: value.config?.enabled === true, maxRunsPerHour: Math.max(1, Math.min(100, Number(value.config?.maxRunsPerHour) || 10)) },
      tasks: Array.isArray(value.tasks) ? value.tasks.map((task) => ({ ...task, runs: Array.isArray(task.runs) ? task.runs : [] })) as ScheduledTask[] : [],
    }
  } catch { return { config: { enabled: false, maxRunsPerHour: 10 }, tasks: [] } }
}

async function save(base: string, state: ScheduledState) {
  await fs.mkdir(base, { recursive: true }); const target = file(base); const tmp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8'); await fs.rename(tmp, target); return state
}
export async function saveScheduledState(base: string, state: ScheduledState) { return save(base, state) }

export function sanitizeTask(input: Partial<ScheduledTask>): Omit<ScheduledTask, 'id' | 'createdAt' | 'updatedAt' | 'runs'> {
  return { name: redactWorkspaceContext(String(input.name || 'Scheduled task')).slice(0, 120), frequency: input.frequency === 'weekdays' || input.frequency === 'every-hours' ? input.frequency : 'daily', hours: Math.max(1, Math.min(24, Number(input.hours) || 4)), prompt: redactWorkspaceContext(String(input.prompt || '')).slice(0, 4000), enabled: input.enabled === true }
}
export function periodMs(task: ScheduledTask) { return task.frequency === 'every-hours' ? (task.hours || 4) * 3_600_000 : 86_400_000 }
export function dueAt(task: ScheduledTask, now = nowClock()) { return (task.lastDueAt || task.createdAt) + periodMs(task) <= now }
export function recentRunCount(task: ScheduledTask, now = nowClock()) { return task.runs.filter((run) => run.startedAt >= now - 60 * 60_000 && ['pending', 'completed', 'failed'].includes(run.status)).length }

/** Recover closed-app work exactly once. Pending approvals are never replayed. */
export async function recoverMissedRuns(base: string, now = nowClock()) {
  const state = await loadScheduledState(base)
  for (const task of state.tasks) {
    for (const run of task.runs.filter((item) => item.status === 'pending')) { run.status = 'missed'; run.detail = redactWorkspaceContext('Missed while PIT Agent was closed; not approved and never replayed.') }
    if (task.enabled && dueAt(task, now)) {
      const due = (task.lastDueAt || task.createdAt) + periodMs(task)
      task.runs = [...task.runs, { id: crypto.randomUUID(), startedAt: now, dueAt: due, status: 'missed' as const, detail: redactWorkspaceContext('Missed while PIT Agent was closed; never replayed.') }].slice(-100)
      task.lastDueAt = now
    }
  }
  return save(base, state)
}
export async function markMissedRuns(base: string, now = nowClock()) { return recoverMissedRuns(base, now) }
export function createPendingRun(task: ScheduledTask, now = nowClock()): ScheduledRun { return { id: crypto.randomUUID(), startedAt: now, dueAt: now, status: 'pending', detail: redactWorkspaceContext('Awaiting normal approval before execution.') } }
export function completeRun(task: ScheduledTask, runId: string, status: 'completed' | 'failed', detail: string) { const run = task.runs.find((item) => item.id === runId); if (!run) return false; run.status = status; run.detail = redactWorkspaceContext(detail).slice(0, 240); return true }
export function addSkippedRun(task: ScheduledTask, now: number, detail: string): ScheduledRun { const run = { id: crypto.randomUUID(), startedAt: now, status: 'skipped' as const, detail: redactWorkspaceContext(detail).slice(0, 240) }; task.runs = [...task.runs, run].slice(-100); return run }
export { nowClock }
