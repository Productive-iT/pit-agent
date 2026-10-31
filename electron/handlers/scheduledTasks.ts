import { app, BrowserWindow, ipcMain } from 'electron'
import crypto from 'node:crypto'
import { dueAt, loadScheduledState, markMissedRuns, sanitizeTask, saveScheduledState, type ScheduledTask } from '../scheduledTaskStore'

const base = () => app.getPath('userData')
let timer: NodeJS.Timeout | undefined

export function registerScheduledTaskHandlers(getWindows: () => BrowserWindow[] = () => []) {
  ipcMain.handle('scheduledTasks:list', async () => { const state = await loadScheduledState(base()); return { ...state, tasks: state.tasks.map(({ ...task }) => task) } })
  ipcMain.handle('scheduledTasks:save', async (_event, input: Partial<ScheduledTask>) => {
    const state = await loadScheduledState(base()); const now = Date.now(); const clean = sanitizeTask(input); const existing = input.id ? state.tasks.find((task) => task.id === input.id) : undefined
    const task: ScheduledTask = existing ? { ...existing, ...clean, updatedAt: now } : { id: crypto.randomUUID(), ...clean, createdAt: now, updatedAt: now, runs: [] }
    state.tasks = existing ? state.tasks.map((item) => item.id === task.id ? task : item) : [...state.tasks, task]; await saveScheduledState(base(), state); return task
  })
  ipcMain.handle('scheduledTasks:delete', async (_event, id: string) => { const state = await loadScheduledState(base()); state.tasks = state.tasks.filter((task) => task.id !== id); await saveScheduledState(base(), state); return { success: true } })
  ipcMain.handle('scheduledTasks:pause', async (_event, id: string, enabled: boolean) => { const state = await loadScheduledState(base()); state.tasks = state.tasks.map((task) => task.id === id ? { ...task, enabled, updatedAt: Date.now() } : task); await saveScheduledState(base(), state); return { success: true } })
  ipcMain.handle('scheduledTasks:config', async (_event, config: { enabled?: boolean; maxRunsPerHour?: number }) => { const state = await loadScheduledState(base()); state.config = { enabled: config.enabled === true, maxRunsPerHour: Math.max(1, Math.min(100, Number(config.maxRunsPerHour) || state.config.maxRunsPerHour)) }; await saveScheduledState(base(), state); return state.config })
  ipcMain.handle('scheduledTasks:runNow', async (_event, id: string) => { const state = await loadScheduledState(base()); const task = state.tasks.find((item) => item.id === id); if (!task) return { error: 'Task not found.' }; const run = { id: crypto.randomUUID(), startedAt: Date.now(), status: 'pending' as const, detail: 'Awaiting normal approval before execution.' }; task.runs = [...task.runs, run].slice(-100); await saveScheduledState(base(), state); for (const win of getWindows()) win.webContents.send('scheduled-task:approval-needed', { taskId: task.id, runId: run.id, prompt: task.prompt }); return run })
  if (!timer) { timer = setInterval(async () => { const state = await markMissedRuns(base()); if (!state.config.enabled) return; for (const task of state.tasks) if (task.enabled && dueAt(task)) for (const win of getWindows()) win.webContents.send('scheduled-task:approval-needed', { taskId: task.id, prompt: task.prompt }) }, 60_000); timer.unref?.() }
}
