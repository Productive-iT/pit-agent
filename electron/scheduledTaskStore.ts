import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

export type ScheduledFrequency = 'daily' | 'weekdays' | 'every-hours'
export type ScheduledRunStatus = 'pending' | 'missed' | 'completed' | 'failed'
export type ScheduledTask = { id: string; name: string; frequency: ScheduledFrequency; hours?: number; prompt: string; enabled: boolean; createdAt: number; updatedAt: number; lastDueAt?: number; runs: Array<{ id: string; startedAt: number; status: ScheduledRunStatus; detail?: string }> }
export type ScheduledConfig = { enabled: boolean; maxRunsPerHour: number }

const redact = (value: string) => value.replace(/(sk-[A-Za-z0-9_-]+|ghp_[A-Za-z0-9_-]+|AKIA[A-Z0-9]+)/g, '[redacted]').slice(0, 4000)
const file = (base: string) => path.join(base, 'scheduled-tasks.json')

export async function loadScheduledState(base: string): Promise<{ config: ScheduledConfig; tasks: ScheduledTask[] }> {
  try {
    const value = JSON.parse(await fs.readFile(file(base), 'utf8'))
    return { config: { enabled: value.config?.enabled === true, maxRunsPerHour: Math.max(1, Math.min(100, Number(value.config?.maxRunsPerHour) || 10)) }, tasks: Array.isArray(value.tasks) ? value.tasks : [] }
  } catch { return { config: { enabled: false, maxRunsPerHour: 10 }, tasks: [] } }
}

async function save(base: string, state: { config: ScheduledConfig; tasks: ScheduledTask[] }) {
  await fs.mkdir(base, { recursive: true }); const target = file(base); const tmp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8'); await fs.rename(tmp, target); return state
}

export async function saveScheduledState(base: string, state: { config: ScheduledConfig; tasks: ScheduledTask[] }) { return save(base, state) }
export function sanitizeTask(input: Partial<ScheduledTask>): Omit<ScheduledTask, 'id' | 'createdAt' | 'updatedAt' | 'runs'> {
  return { name: String(input.name || 'Scheduled task').slice(0, 120), frequency: input.frequency === 'weekdays' || input.frequency === 'every-hours' ? input.frequency : 'daily', hours: Math.max(1, Math.min(24, Number(input.hours) || 4)), prompt: redact(String(input.prompt || '')), enabled: input.enabled === true }
}
export function dueAt(task: ScheduledTask, now = Date.now()) { const period = task.frequency === 'every-hours' ? (task.hours || 4) * 3_600_000 : 86_400_000; return (task.lastDueAt || task.createdAt) + period <= now }
export async function markMissedRuns(base: string, now = Date.now()) {
  const state = await loadScheduledState(base); if (!state.config.enabled) return state
  for (const task of state.tasks) if (task.enabled && dueAt(task, now)) { task.lastDueAt = now; task.runs = [...task.runs, { id: crypto.randomUUID(), startedAt: now, status: 'missed' as const, detail: 'Missed while PIT Agent was closed; never replayed.' }].slice(-100) }
  return save(base, state)
}
