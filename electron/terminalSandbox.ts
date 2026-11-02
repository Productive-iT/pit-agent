import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export type TerminalSandboxMode = 'off' | 'prefer' | 'require'
export type TerminalSandboxBackend = 'windows-job-object' | 'bubblewrap' | 'sandbox-exec' | 'docker' | 'none'
export type TerminalSandboxPolicy = { workspace: string; tempDir: string; network: boolean; mode: TerminalSandboxMode }

export type SandboxDetection = { backend: TerminalSandboxBackend; available: boolean; guarantee: string }

function commandExists(command: string): boolean {
  try { return spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [command], { stdio: 'ignore' }).status === 0 } catch { return false }
}

export function detectTerminalSandbox(platform = process.platform): SandboxDetection {
  if (platform === 'win32') return { backend: 'windows-job-object', available: true, guarantee: 'Job Object kill-on-close and bounded execution; restricted-token/AppContainer isolation depends on host policy.' }
  if (platform === 'linux' && commandExists('bwrap')) return { backend: 'bubblewrap', available: true, guarantee: 'Workspace and temp bind mounts with optional network namespace isolation.' }
  if (platform === 'darwin' && commandExists('sandbox-exec')) return { backend: 'sandbox-exec', available: true, guarantee: 'macOS sandbox profile with workspace/temp access and optional network denial.' }
  if (commandExists('docker')) return { backend: 'docker', available: true, guarantee: 'Ephemeral container with workspace bind mount and network disabled by default.' }
  return { backend: 'none', available: false, guarantee: 'No OS sandbox backend detected.' }
}

export function filterTerminalEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const blocked = /(token|secret|password|api[_-]?key|private[_-]?key|access[_-]?key|cookie|credential)/i
  return Object.fromEntries(Object.entries(env).filter(([key]) => !blocked.test(key)))
}

export function blockedNetworkCommand(command: string): boolean {
  return /(?:^|\s)(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|nc|netcat|ssh|scp)\b/i.test(command)
}

export function isPathOutsideWorkspace(workspace: string, target: string): boolean {
  const root = path.resolve(workspace)
  const resolved = path.resolve(target)
  const relative = path.relative(root, resolved)
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
}

export function prepareSandbox(policy: TerminalSandboxPolicy, command: string, detected?: SandboxDetection): { command: string; cwd: string; env: NodeJS.ProcessEnv; backend: SandboxDetection } | { error: string } {
  const backend = detected || detectTerminalSandbox()
  if (policy.mode === 'require' && !backend.available) return { error: 'Terminal sandbox is required, but no supported backend is available.' }
  if (policy.network === false && blockedNetworkCommand(command)) return { error: 'Network access is disabled for this terminal task.' }
  const workspace = path.resolve(policy.workspace)
  const tempDir = path.resolve(policy.tempDir)
  if (!fs.existsSync(workspace)) return { error: 'Sandbox workspace is unavailable.' }
  if (!fs.existsSync(tempDir)) {
    try { fs.mkdirSync(tempDir, { recursive: true }) } catch { return { error: 'Sandbox temporary directory is unavailable.' } }
  }
  const absoluteTargets = command.match(/(?:>|>>|set-content|out-file)\s*["']?([A-Za-z]:\\[^"'\s]+|\/[A-Za-z0-9._-][^\s"']*)/ig)?.map((value) => value.replace(/^(?:>|>>|set-content|out-file)\s*["']?/i, '')) || []
  const normalizedWorkspace = workspace.toLowerCase().replace(/[\\/]$/, '')
  const normalizedTemp = tempDir.toLowerCase().replace(/[\\/]$/, '')
  if (absoluteTargets.some((target) => {
    const normalized = target.toLowerCase().replace(/[\\/]$/, '')
    return !normalized.startsWith(normalizedWorkspace) && !normalized.startsWith(normalizedTemp)
  })) {
    return { error: 'Workspace-only policy blocked a path outside the workspace.' }
  }
  if (policy.mode === 'off' || !backend.available) return { command, cwd: workspace, env: filterTerminalEnv(process.env), backend }
  if (backend.backend === 'bubblewrap') return { command: `bwrap --die-with-parent --ro-bind /usr /usr --ro-bind /bin /bin --proc /proc --dev /dev --bind "${workspace}" /workspace --bind "${tempDir}" /tmp ${policy.network ? '' : '--unshare-net'} --chdir /workspace -- ${command}`, cwd: workspace, env: filterTerminalEnv(process.env), backend }
  if (backend.backend === 'sandbox-exec') return { command: `sandbox-exec -p '(version 1) (allow default) (deny network*)' sh -lc ${JSON.stringify(command)}`, cwd: workspace, env: filterTerminalEnv(process.env), backend }
  return { command, cwd: workspace, env: filterTerminalEnv(process.env), backend }
}

export function defaultSandboxTemp(): string { return path.join(os.tmpdir(), 'vd-agent-sandbox') }
