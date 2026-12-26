/**
 * @author Virender Dhiman
 * @year 2025
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Terminal PTY IPC Handlers
 * Real terminal management using node-pty (PowerShell on Windows, bash on Mac/Linux).
 * The opt-in terminal sandbox (#96) wraps the live shell in Docker, bubblewrap,
 * WSL + bubblewrap, or macOS sandbox-exec. Setting 'off' keeps the legacy spawn unchanged.
 */
import { app, ipcMain, BrowserWindow } from 'electron'
import { spawn as ptySpawn } from 'node-pty'
import {
  availableTerminalSandboxBackends,
  buildTerminalShellPlan,
  cleanupTerminalSandboxContainers,
  defaultSandboxTemp,
  detectTerminalSandboxCached,
  filterTerminalEnv,
  normalizeTerminalSandboxSetting,
  removeTerminalContainer,
  type TerminalSandboxRootInput,
} from '../terminalSandbox'
import { loadRuntimeSettings } from './settings'

interface IPtyInstance {
  pty: any
  buffer: string
  containerName?: string
}

/** Resolve PTY env from the current setting; disabled keeps the same object reference. */
export function resolveTerminalSpawnEnv(
  filterEnabled: boolean,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return filterEnabled ? filterTerminalEnv(env) : env
}

export function registerTerminalHandlers(
  getWindows: () => BrowserWindow[],
  getWorkspaceRoots: () => ReadonlyArray<TerminalSandboxRootInput> | null | undefined = () => [],
  getPrimaryRootPath: () => string | null | undefined = () => null,
) {
  const send = (channel: string, ...args: unknown[]) => {
    for (const window of getWindows()) if (!window.isDestroyed()) window.webContents.send(channel, ...args)
  }
  const terminals: Map<string, IPtyInstance> = new Map()
  const cleanupContainer = (term: IPtyInstance) => {
    if (term.containerName) {
      removeTerminalContainer(term.containerName)
      term.containerName = undefined
    }
  }

  // Remove stale pit-term-* containers left by a previous crash before any new shell starts.
  cleanupTerminalSandboxContainers()

  ipcMain.handle('terminal:create', async (_event, termId: string, cwd: string) => {
    try {
      const settings = await loadRuntimeSettings()
      const roots: TerminalSandboxRootInput[] = (getWorkspaceRoots() || []).map((root) =>
        typeof root === 'string' ? root : { path: root?.path, name: root?.name })
      const plan = buildTerminalShellPlan({
        setting: normalizeTerminalSandboxSetting(settings.terminalSandbox),
        termId,
        roots,
        primaryRootPath: getPrimaryRootPath() || undefined,
        tempDir: defaultSandboxTemp(),
        network: false,
        shellCwd: cwd,
        filterEnv: settings.terminalFilterEnv === true,
      })
      // Never inherit a stale container with the same name.
      if (plan.containerName) removeTerminalContainer(plan.containerName)
      const pty = ptySpawn(plan.command, plan.args, {
        name: 'xterm-256color',
        cols: 120,
        rows: 30,
        cwd: plan.cwd,
        env: plan.env as Record<string, string>,
      })

      const termInstance: IPtyInstance = { pty, buffer: '', containerName: plan.containerName }
      terminals.set(termId, termInstance)

      pty.onData((data: string) => {
        termInstance.buffer += data
        send('terminal:data', termId, data)
      })

      pty.onExit(({ exitCode }: { exitCode: number }) => {
        cleanupContainer(termInstance)
        send('terminal:exit', termId, exitCode)
        terminals.delete(termId)
      })

      return {
        success: true,
        sandbox: {
          requested: plan.sandboxRequested,
          isolated: plan.isolated,
          backend: plan.backend,
          ...(plan.banner ? { banner: plan.banner } : {}),
        },
      }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('terminal:write', async (_event, termId: string, data: string) => {
    const term = terminals.get(termId)
    if (term) term.pty.write(data)
  })

  ipcMain.handle('terminal:resize', async (_event, termId: string, cols: number, rows: number) => {
    const term = terminals.get(termId)
    if (term) term.pty.resize(cols, rows)
  })

  ipcMain.handle('terminal:kill', async (_event, termId: string) => {
    const term = terminals.get(termId)
    if (term) {
      try { term.pty.kill() } catch { /* already gone */ }
      cleanupContainer(term)
      terminals.delete(termId)
    }
  })

  ipcMain.handle('terminalSandbox:info', async () => {
    const settings = await loadRuntimeSettings()
    return {
      setting: normalizeTerminalSandboxSetting(settings.terminalSandbox),
      detected: detectTerminalSandboxCached(),
      available: availableTerminalSandboxBackends(),
      platform: process.platform,
      dockerSocketMounted: false,
    }
  })

  // Kill every PTY and remove every sandbox container on app quit (no orphan shells/containers).
  app.on?.('before-quit', () => {
    for (const term of terminals.values()) {
      try { term.pty.kill() } catch { /* already gone */ }
      cleanupContainer(term)
    }
    terminals.clear()
    cleanupTerminalSandboxContainers()
  })
}
