import { app, BrowserWindow, Notification, ipcMain } from 'electron'
import crypto from 'node:crypto'
import { completeRun, createPendingRun, dueAt, loadScheduledState, recoverMissedRuns, recentRunCount, sanitizeTask, saveScheduledState, addSkippedRun, type Clock, type ScheduledTask } from '../scheduledTaskStore'
import { redactWorkspaceContext } from '../workspaceRules'

const base = () => app.getPath('userData')
let timer: NodeJS.Timeout | undefined

/** Select exactly one renderer for a scheduled-task request. */
export function selectScheduledWindow<T extends { isDestroyed: () => boolean; isFocused: () => boolean }>(windows: T[]): T | undefined {
  const available = windows.filter((window) => !window.isDestroyed())
  return available.find((window) => window.isFocused()) || available[0]
}

export function registerScheduledTaskHandlers(getWindows: () => BrowserWindow[] = () => [], clock: Clock = () => Date.now()) {
  // Startup recovery is the only place that marks closed-app due work as missed.
  void recoverMissedRuns(base(), clock())
  ipcMain.handle('scheduledTasks:list', async () => { const state = await loadScheduledState(base()); return { ...state, tasks: state.tasks.map(({ ...task }) => task) } })
  ipcMain.handle('scheduledTasks:save', async (_event, input: Partial<ScheduledTask>) => {
    const state = await loadScheduledState(base()); const now = clock(); const clean = sanitizeTask(input); const existing = input.id ? state.tasks.find((task) => task.id === input.id) : undefined
    const task: ScheduledTask = existing ? { ...existing, ...clean, updatedAt: now } : { id: crypto.randomUUID(), ...clean, createdAt: now, updatedAt: now, runs: [] }
    state.tasks = existing ? state.tasks.map((item) => item.id === task.id ? task : item) : [...state.tasks, task]; await saveScheduledState(base(), state); return task
  })
  ipcMain.handle('scheduledTasks:delete', async (_event, id: string) => { const state = await loadScheduledState(base()); state.tasks = state.tasks.filter((task) => task.id !== id); await saveScheduledState(base(), state); return { success: true } })
  ipcMain.handle('scheduledTasks:pause', async (_event, id: string, enabled: boolean) => { const state = await loadScheduledState(base()); state.tasks = state.tasks.map((task) => task.id === id ? { ...task, enabled, updatedAt: clock() } : task); await saveScheduledState(base(), state); return { success: true } })
  ipcMain.handle('scheduledTasks:config', async (_event, config: { enabled?: boolean; maxRunsPerHour?: number }) => { const state = await loadScheduledState(base()); state.config = { enabled: config.enabled === true, maxRunsPerHour: Math.max(1, Math.min(100, Number(config.maxRunsPerHour) || state.config.maxRunsPerHour)) }; await saveScheduledState(base(), state); return state.config })
  ipcMain.handle('scheduledTasks:complete', async (_event, taskId: string, runId: string, status: 'completed' | 'failed', detail: string) => { const state = await loadScheduledState(base()); const task = state.tasks.find((item) => item.id === taskId); if (!task || !completeRun(task, runId, status, detail)) return { error: 'Scheduled run not found.' }; await saveScheduledState(base(), state); return { success: true } })
  ipcMain.handle('scheduledTasks:decision', async (_event, taskId: string, runId: string, approved: boolean) => { const state = await loadScheduledState(base()); const task = state.tasks.find((item) => item.id === taskId); const run = task?.runs.find((item) => item.id === runId); if (!task || !run) return { error: 'Scheduled run not found.' }; if (!approved) { completeRun(task, runId, 'failed', 'Denied by user.'); await saveScheduledState(base(), state); return { success: true, denied: true } } const target = selectScheduledWindow(getWindows()); if (!target) return { error: 'No application window available to dispatch scheduled prompt.' }; await saveScheduledState(base(), state); target.webContents.send('scheduled-task:execute', { taskId, runId, taskName: task.name, prompt: redactWorkspaceContext(task.prompt) }); return { success: true, approved: true } })
  const requestRun = async (task: ScheduledTask, state: Awaited<ReturnType<typeof loadScheduledState>>, now: number) => {
    if (!state.config.enabled) { const skipped = addSkippedRun(task, now, 'Skipped: global kill switch is disabled.'); await saveScheduledState(base(), state); return skipped }
    if (recentRunCount(task, now) >= state.config.maxRunsPerHour) { const skipped = addSkippedRun(task, now, 'Skipped: rate cap reached.'); await saveScheduledState(base(), state); return skipped }
    const run = createPendingRun(task, now); task.runs = [...task.runs, run].slice(-100); await saveScheduledState(base(), state)
    const windows = getWindows()
    const target = selectScheduledWindow(windows)
    if (target) target.webContents.send('scheduled-task:approval-needed', { taskId: task.id, runId: run.id, taskName: task.name, prompt: redactWorkspaceContext(task.prompt) })
    if (windows.some((win) => !win.isFocused()) && Notification.isSupported()) new Notification({ title: 'Scheduled task approval needed', body: 'A scheduled task is waiting for approval.' }).show()
    return run
  }
  ipcMain.handle('scheduledTasks:runNow', async (_event, id: string) => { const state = await loadScheduledState(base()); const task = state.tasks.find((item) => item.id === id); if (!task) return { error: 'Task not found.' }; return requestRun(task, state, clock()) })
  if (!timer) {
    timer = setInterval(async () => {
      const state = await loadScheduledState(base()); if (!state.config.enabled) return
      const now = clock()
      for (const task of state.tasks) if (task.enabled && dueAt(task, now)) { await requestRun(task, state, now); task.lastDueAt = now; await saveScheduledState(base(), state) }
    }, 60_000)
    timer.unref?.()
  }
}
