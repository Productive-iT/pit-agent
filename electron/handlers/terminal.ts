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
import { spawn } from 'node:child_process'
import path from 'node:path'
import { spawn as ptySpawn } from 'node-pty'
import {
  availableTerminalSandboxBackends,
  buildTerminalShellPlan,
  cleanupStaleTerminalSandboxContainers,
  cleanupTerminalSandboxContainers,
  defaultSandboxTemp,
  detectTerminalSandboxCached,
  dockerImageProbeCached,
  filterTerminalEnv,
  normalizeTerminalSandboxSetting,
  removeTerminalContainer,
  resetTerminalSandboxDetectionCache,
  TERMINAL_SANDBOX_DOCKER_IMAGE,
  type TerminalSandboxRootInput,
} from '../terminalSandbox'
import { confirmAgentAction } from '../approvalDialog'
import { loadRuntimeSettings } from './settings'

/** Upper bound for the opt-in `docker pull` that prepares the sandbox image. */
export const SANDBOX_IMAGE_PREPARE_TIMEOUT_MS = 5 * 60_000

/** Pull the sandbox image; kill the child and fail when it exceeds the timeout. */
export function prepareSandboxImage(timeoutMs: number = SANDBOX_IMAGE_PREPARE_TIMEOUT_MS): Promise<{ success: boolean; error?: string }> {
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (result: { success: boolean; error?: string }) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }
    const child = spawn('docker', ['pull', TERMINAL_SANDBOX_DOCKER_IMAGE], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr?.on('data', (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-500) })
    const seconds = Math.max(1, Math.round(timeoutMs / 1000))
    timer = setTimeout(() => {
      try { child.kill() } catch { /* already gone */ }
      finish({ success: false, error: `Docker image preparation timed out after ${seconds}s.` })
    }, timeoutMs)
    child.once('error', (error) => finish({ success: false, error: error.message }))
    child.once('close', (code) => {
      if (code === 0) resetTerminalSandboxDetectionCache()
      finish(code === 0 ? { success: true } : { success: false, error: stderr || 'Docker image preparation failed.' })
    })
  })
}

interface IPtyInstance {
  pty: any
  buffer: string
  containerName?: string
  /** Host folder where the shell opened, resolved. */
  startedIn: string
  /** Folder the shell shows as its working directory (mount path for Docker, bubblewrap and WSL). */
  shownIn: string
  /** Host workspace root to sandbox mount path map for this terminal. */
  mounts: Array<{ path: string; mount: string }>
  /** Workspace root that contains startedIn at open time, or null when the shell opened outside all roots. */
  rootPath: string | null
  /** Name of the workspace root that contains startedIn, when rootPath is set. */
  rootName: string | null
  /** Last primary workspace root this terminal was told about (or opened with). */
  knownPrimary: string | null
  /** Primary root currently named in the terminal's primary-change notice, or null when there is no warning. */
  primaryWarning: string | null
  /** Display name for the primary root in the warning, so notices stay short. */
  primaryWarningName: string | null
  /** Last workspace notice sent to the renderer; an empty string means the banner is cleared. */
  lastWorkspaceNotice: string
}

function normalizedPathKey(value: string): string {
  const resolved = path.resolve(value).replace(/[\\/]+$/, '')
  return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved
}

function pathInsideRoot(target: string, root: string): boolean {
  const child = normalizedPathKey(target)
  const parent = normalizedPathKey(root)
  return child === parent || child.startsWith(`${parent}${path.sep}`)
}

interface WorkspaceRootEntry {
  path: string
  name: string
}

function workspaceRootEntries(roots: ReadonlyArray<TerminalSandboxRootInput> | null | undefined): WorkspaceRootEntry[] {
  return (roots || []).flatMap((root) => {
    const rawPath = typeof root === 'string' ? root : root?.path
    if (typeof rawPath !== 'string' || !rawPath.trim()) return []
    const resolved = path.resolve(rawPath)
    const rawName = typeof root === 'string' ? '' : root?.name
    const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : path.basename(resolved)
    return [{ path: resolved, name }]
  })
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
): { notifyWorkspaceChanged: () => void } {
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

  /** Tell running terminals when their root is removed or the primary root changes, and clear or refresh the notice once it is resolved. */
  const notifyWorkspaceChanged = () => {
    if (!terminals.size) return
    const rootEntries = workspaceRootEntries(getWorkspaceRoots())
    const roots = rootEntries.map((entry) => entry.path)
    const rawPrimary = getPrimaryRootPath()
    const primary = typeof rawPrimary === 'string' && rawPrimary.trim() ? path.resolve(rawPrimary) : null
    const primaryKey = primary ? normalizedPathKey(primary) : null
    const displayPath = (term: IPtyInstance, hostPath: string): string => {
      const match = term.mounts.find((mount) => normalizedPathKey(mount.path) === normalizedPathKey(hostPath))
      return match ? match.mount : hostPath
    }
    for (const [termId, term] of terminals) {
      const insideRoot = term.rootPath ? roots.some((root) => pathInsideRoot(term.startedIn, root)) : false
      const previousPrimaryKey = term.knownPrimary ? normalizedPathKey(term.knownPrimary) : null
      if (primary && primaryKey !== previousPrimaryKey) {
        // Compare with the terminal's workspace root, so a terminal opened in a subfolder clears its warning too.
        const changed = primaryKey !== normalizedPathKey(term.rootPath || term.startedIn)
        term.primaryWarning = changed ? primary : null
        const entry = changed ? rootEntries.find((root) => normalizedPathKey(root.path) === primaryKey) : undefined
        term.primaryWarningName = changed ? entry?.name || primary : null
        term.knownPrimary = primary
      }
      const parts: string[] = []
      if (term.rootPath && !insideRoot) {
        parts.push(`Workspace folder removed: ${term.rootName || displayPath(term, term.rootPath)}.`)
      }
      if (term.primaryWarning) {
        parts.push(`Primary workspace folder changed to ${term.primaryWarningName || displayPath(term, term.primaryWarning)}.`)
      }
      const stillIn = term.rootName || displayPath(term, term.shownIn)
      const message = parts.length
        ? `${parts.join(' ')} This terminal is still in ${stillIn}. Open a new terminal to use the current workspace.`
        : ''
      if (message === term.lastWorkspaceNotice) continue
      term.lastWorkspaceNotice = message
      send('terminal:notice', termId, message)
    }
  }

  // Remove stale pit-term-* containers whose app process is gone; keep live containers of another instance.
  cleanupStaleTerminalSandboxContainers()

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

      const rawPrimary = getPrimaryRootPath()
      const startedIn = path.resolve(plan.cwd)
      const containingRootEntry = workspaceRootEntries(roots)
        .filter((root) => pathInsideRoot(startedIn, root.path))
        .sort((left, right) => right.path.length - left.path.length)[0] || null
      const primary = typeof rawPrimary === 'string' && rawPrimary.trim() ? path.resolve(rawPrimary) : null
      const termInstance: IPtyInstance = {
        pty, buffer: '', containerName: plan.containerName,
        startedIn,
        shownIn: plan.openedIn || startedIn,
        mounts: plan.mounts || [],
        rootPath: containingRootEntry?.path || null,
        rootName: containingRootEntry?.name || null,
        knownPrimary: primary,
        primaryWarning: null,
        primaryWarningName: null,
        lastWorkspaceNotice: '',
      }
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
      image: { name: TERMINAL_SANDBOX_DOCKER_IMAGE, present: dockerImageProbeCached(TERMINAL_SANDBOX_DOCKER_IMAGE) },
      platform: process.platform,
      dockerSocketMounted: false,
    }
  })

  // Opt-in sandbox image preparation lives with the other terminal sandbox handlers.
  ipcMain.handle('terminalSandbox:prepareImage', async (event) => {
    try {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const approval = await confirmAgentAction(owner, 'Prepare terminal sandbox image', 'Download alpine:3.20 from Docker Hub. This is an opt-in prerequisite for isolated terminal commands.')
      if (approval.action !== 'approve') return { success: false, error: 'Preparation cancelled.' }
      return await prepareSandboxImage()
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) }
    }
  })

  // Kill every PTY and remove this app run's sandbox containers on quit (no orphan shells/containers).
  app.on?.('before-quit', () => {
    for (const term of terminals.values()) {
      try { term.pty.kill() } catch { /* already gone */ }
      cleanupContainer(term)
    }
    terminals.clear()
    cleanupTerminalSandboxContainers()
  })

  return { notifyWorkspaceChanged }
}
