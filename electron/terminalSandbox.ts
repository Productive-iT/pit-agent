import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export type TerminalSandboxMode = 'off' | 'prefer' | 'require'
export type TerminalSandboxBackend = 'windows-job-object' | 'docker' | 'wsl-bwrap' | 'bubblewrap' | 'sandbox-exec' | 'none'
export type TerminalSandboxPolicy = { workspace: string; tempDir: string; network: boolean; mode: TerminalSandboxMode; containerName?: string }
export type SandboxDetection = { backend: TerminalSandboxBackend; available: boolean; isolated: boolean; guarantee: string; distro?: string }
export type PreparedSandbox = { command: string; cwd: string; env: NodeJS.ProcessEnv; backend: SandboxDetection; isolated: boolean; guardLabel: 'best-effort' | 'os-isolated'; containerName?: string }

function commandExists(command: string): boolean {
  try { return spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [command], { stdio: 'ignore' }).status === 0 } catch { return false }
}
export function dockerImageAvailable(image = 'alpine:3.20'): boolean {
  if (!commandExists('docker')) return false
  try { return spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore', timeout: 1500 }).status === 0 } catch { return false }
}
function dockerAvailable(): boolean {
  if (!commandExists('docker')) return false
  try {
    if (spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { stdio: 'ignore', timeout: 1500 }).status !== 0) return false
    return dockerImageAvailable()
  } catch { return false }
}
function wslBwrapDistro(): string | undefined {
  try {
    const listed = spawnSync('wsl.exe', ['-l', '-q'], { encoding: 'utf8', timeout: 1500 }).stdout || ''
    for (const distro of listed.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
      const probe = spawnSync('wsl.exe', ['-d', distro, '--', 'sh', '-lc', 'command -v bwrap'], { encoding: 'utf8', timeout: 1500 })
      if (probe.status === 0 && probe.stdout?.trim()) return distro
    }
  } catch { /* WSL is optional. */ }
  return undefined
}

export function detectTerminalSandbox(platform = process.platform): SandboxDetection {
  if (platform === 'win32') {
    if (dockerAvailable()) return { backend: 'docker', available: true, isolated: true, guarantee: 'Docker container isolation with workspace bind mount, non-root user, CPU/memory limits, and network policy.' }
    const distro = wslBwrapDistro()
    if (distro) return { backend: 'wsl-bwrap', available: true, isolated: true, distro, guarantee: 'WSL2 bubblewrap isolation with workspace/temp bind mounts and network namespace policy.' }
    return { backend: 'windows-job-object', available: true, isolated: false, guarantee: 'Resource-limits fallback label only: current process-tree termination and command timeout; no filesystem or network isolation.' }
  }
  if (platform === 'linux' && commandExists('bwrap')) return { backend: 'bubblewrap', available: true, isolated: true, guarantee: 'Bubblewrap OS isolation with all namespaces unshared and workspace/temp bind mounts.' }
  if (platform === 'darwin' && commandExists('sandbox-exec')) return { backend: 'sandbox-exec', available: true, isolated: true, guarantee: 'Deny-by-default macOS profile with workspace/temp writes and policy-controlled network.' }
  if (dockerAvailable()) return { backend: 'docker', available: true, isolated: true, guarantee: 'Docker container isolation with workspace bind mount, non-root user, CPU/memory limits, and network policy.' }
  return { backend: 'none', available: false, isolated: false, guarantee: 'No OS isolation backend detected.' }
}

export function filterTerminalEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const blocked = /(token|secret|password|api[_-]?key|private[_-]?key|access[_-]?key|cookie|credential)/i
  return Object.fromEntries(Object.entries(env).filter(([key]) => !blocked.test(key)))
}
export function blockedNetworkCommand(command: string): boolean {
  return /(?:^|\s)(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|nc|netcat|ssh|scp|python\s+-c|powershell\s+.*(?:invoke-webrequest|invoke-restmethod))\b/i.test(command)
}
export function isPathOutsideWorkspace(workspace: string, target: string): boolean {
  const relative = path.relative(path.resolve(workspace), path.resolve(target))
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
}
/** True when target equals root or is a child path (root + separator), never a sibling prefix match. */
export function pathIsInsideRoot(target: string, root: string): boolean {
  if (target === root) return true
  return target.startsWith(`${root}\\`) || target.startsWith(`${root}/`)
}

/** True when a shell redirect/out-file target escapes the workspace/temp (or sandbox mounts). */
export function redirectTargetsOutsideWorkspace(
  command: string,
  workspace: string,
  tempDir: string,
  isolatedBackend: boolean,
): boolean {
  const absoluteTargets = command.match(/(?:>|>>|set-content|out-file)\s*["']?([A-Za-z]:\\[^"'\s]+|\/[A-Za-z0-9._/-][^\s"']*)/ig)
    ?.map((value) => value.replace(/^(?:>|>>|set-content|out-file)\s*["']?/i, '')) || []
  if (!absoluteTargets.length) return false
  const normalizedWorkspace = path.resolve(workspace).toLowerCase().replace(/[\\/]$/, '')
  const normalizedTemp = path.resolve(tempDir).toLowerCase().replace(/[\\/]$/, '')
  return absoluteTargets.some((target) => {
    const normalized = target.toLowerCase().replace(/[\\/;]+$/g, '')
    if (isolatedBackend && (normalized === '/workspace' || normalized.startsWith('/workspace/') || normalized === '/tmp' || normalized.startsWith('/tmp/'))) {
      return false
    }
    return !pathIsInsideRoot(normalized, normalizedWorkspace) && !pathIsInsideRoot(normalized, normalizedTemp)
  })
}

function shellQuote(value: string): string { return `'${value.replace(/'/g, `'"'"'`)}'` }
function wslPath(value: string): string {
  const normalized = path.win32.normalize(value).replace(/\\/g, '/')
  return normalized[0] && normalized[1] === ':' ? `/mnt/${normalized[0].toLowerCase()}${normalized.slice(2)}` : normalized
}
function buildBwrap(policy: TerminalSandboxPolicy, command: string): string {
  const binds = ['--ro-bind /usr /usr', '--ro-bind /bin /bin', '--ro-bind /lib /lib', '--ro-bind /lib64 /lib64', '--proc /proc', '--dev /dev', `--bind ${shellQuote(policy.workspace)} /workspace`, `--bind ${shellQuote(policy.tempDir)} /tmp`]
  if (policy.network) binds.push('--share-net', '--ro-bind /etc/resolv.conf /etc/resolv.conf')
  else binds.push('--unshare-net')
  return `bwrap --die-with-parent --unshare-all --new-session ${binds.join(' ')} --chdir /workspace -- sh -lc ${shellQuote(command)}`
}
function dockerQuote(value: string): string { return `"${value.replace(/"/g, '\\"')}"` }
function buildDocker(policy: TerminalSandboxPolicy, command: string): string {
  const name = policy.containerName || `pit-sbx-${Date.now().toString(36)}`
  return `docker run --rm --pull never --name ${name} --init --network ${policy.network ? 'bridge' : 'none'} --user 1000:1000 --memory 1g --cpus 1 -v ${dockerQuote(`${policy.workspace}:/workspace`)} -v ${dockerQuote(`${policy.tempDir}:/tmp`)} -w /workspace alpine:3.20 sh -lc ${dockerQuote(command)}`
}
function buildWsl(policy: TerminalSandboxPolicy, command: string, distro: string): string {
  const inner = buildBwrap({ ...policy, workspace: wslPath(policy.workspace), tempDir: wslPath(policy.tempDir) }, command)
  return `wsl.exe -d ${shellQuote(distro)} -- sh -lc ${shellQuote(inner)}`
}
function buildMac(policy: TerminalSandboxPolicy, command: string): string {
  const profile = `(version 1) (deny default) (allow process*) (allow file-read* (subpath "/usr") (subpath "/bin") (subpath "/lib") (subpath "/System")) (allow file-write* (subpath ${JSON.stringify(policy.workspace)}) (subpath ${JSON.stringify(policy.tempDir)})) ${policy.network ? '(allow network*)' : '(deny network*)'}`
  return `sandbox-exec -p ${shellQuote(profile)} /bin/sh -lc ${shellQuote(command)}`
}

export function prepareSandbox(policy: TerminalSandboxPolicy, command: string, detected?: SandboxDetection): PreparedSandbox | { error: string } {
  const backend = detected || detectTerminalSandbox()
  if (policy.mode === 'require' && (!backend.available || !backend.isolated)) return { error: 'Terminal sandbox is required, but no OS isolation backend is available.' }
  if (policy.network === false && blockedNetworkCommand(command)) return { error: 'Network access is disabled for this terminal task.' }
  const workspace = path.resolve(policy.workspace)
  const tempDir = path.resolve(policy.tempDir)
  if (!fs.existsSync(workspace)) return { error: 'Sandbox workspace is unavailable.' }
  if (!fs.existsSync(tempDir)) { try { fs.mkdirSync(tempDir, { recursive: true }) } catch { return { error: 'Sandbox temporary directory is unavailable.' } } }
  // Best-effort redirect/path guard. Isolated backends remount the workspace at /workspace
  // and temp at /tmp, so those container paths are allowed; host absolute paths still must
  // stay under the real workspace/temp directories.
  if (redirectTargetsOutsideWorkspace(command, workspace, tempDir, backend.isolated)) {
    return { error: 'Workspace-only policy blocked a path outside the workspace.' }
  }
  const base = { cwd: workspace, env: filterTerminalEnv(process.env), backend, isolated: backend.isolated, guardLabel: backend.isolated ? 'os-isolated' as const : 'best-effort' as const, containerName: backend.backend === 'docker' && policy.mode !== 'off' ? policy.containerName : undefined }
  if (policy.mode === 'off') return { command, ...base }
  if (backend.backend === 'bubblewrap') return { command: buildBwrap({ ...policy, workspace, tempDir }, command), ...base }
  if (backend.backend === 'docker') return { command: buildDocker({ ...policy, workspace, tempDir }, command), ...base }
  if (backend.backend === 'wsl-bwrap' && backend.distro) return { command: buildWsl({ ...policy, workspace, tempDir }, command, backend.distro), ...base }
  if (backend.backend === 'sandbox-exec') return { command: buildMac({ ...policy, workspace, tempDir }, command), ...base }
  return { command, ...base }
}
export function defaultSandboxTemp(): string { return path.join(os.tmpdir(), 'pit-agent-sandbox') }

export type TerminalSandboxSetting = 'off' | 'auto' | 'docker' | 'bwrap' | 'wsl-bwrap' | 'sandbox-exec'
export const TERMINAL_SANDBOX_SETTINGS: readonly TerminalSandboxSetting[] = ['off', 'auto', 'docker', 'bwrap', 'wsl-bwrap', 'sandbox-exec']
export const TERMINAL_SANDBOX_DETECTION_TTL_MS = 60_000

export function normalizeTerminalSandboxSetting(value: unknown): TerminalSandboxSetting {
  return typeof value === 'string' && (TERMINAL_SANDBOX_SETTINGS as readonly string[]).includes(value)
    ? value as TerminalSandboxSetting
    : 'off'
}

let detectionCache: { at: number; value: SandboxDetection } | null = null

/** Detection is cached and bounded by spawnSync timeouts; failures degrade to an unisolated result. */
export function detectTerminalSandboxCached(options: { refresh?: boolean; ttlMs?: number } = {}): SandboxDetection {
  const now = Date.now()
  const ttl = options.ttlMs ?? TERMINAL_SANDBOX_DETECTION_TTL_MS
  if (!options.refresh && detectionCache && now - detectionCache.at < ttl) return detectionCache.value
  let value: SandboxDetection
  try {
    value = detectTerminalSandbox()
  } catch {
    value = { backend: 'none', available: false, isolated: false, guarantee: 'Sandbox detection failed or timed out.' }
  }
  detectionCache = { at: Date.now(), value }
  return value
}

export function resetTerminalSandboxDetectionCache(): void {
  detectionCache = null
}

/** Every backend this machine can use for the integrated terminal (for the settings page). */
export function availableTerminalSandboxBackends(): TerminalSandboxBackend[] {
  const detected = detectTerminalSandboxCached()
  const list: TerminalSandboxBackend[] = []
  if (detected.available) list.push(detected.backend)
  if (process.platform === 'win32') {
    if (!list.includes('docker') && dockerAvailable()) list.push('docker')
    if (!list.includes('wsl-bwrap') && wslBwrapDistro()) list.push('wsl-bwrap')
    if (!list.includes('windows-job-object')) list.push('windows-job-object')
  }
  if (process.platform === 'linux' && !list.includes('bubblewrap') && commandExists('bwrap')) list.push('bubblewrap')
  if (process.platform === 'darwin' && !list.includes('sandbox-exec') && commandExists('sandbox-exec')) list.push('sandbox-exec')
  if (!list.includes('docker') && process.platform !== 'win32' && dockerAvailable()) list.push('docker')
  return list
}

export function defaultShellFor(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'powershell.exe' : 'bash'
}

export function terminalContainerName(termId: string): string {
  const safe = String(termId || '').replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^-+/, '').slice(0, 48)
  return `pit-term-${safe || 'terminal'}`
}

export type TerminalShellPlan = {
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  backend: TerminalSandboxBackend
  isolated: boolean
  sandboxRequested: boolean
  banner?: string
  containerName?: string
}

export type TerminalShellPlanInput = {
  setting: TerminalSandboxSetting
  termId: string
  workspace?: string | null
  tempDir?: string
  network?: boolean
  /** Legacy interactive cwd (used when the shell is not sandboxed). */
  shellCwd?: string
  filterEnv?: boolean
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** Test seam: skip live detection and use this backend result. */
  detected?: SandboxDetection
}

/** Explicit backend setting or auto; an unavailable explicit backend is never silently replaced. */
export function selectTerminalSandboxBackend(
  setting: TerminalSandboxSetting,
  detected: SandboxDetection,
): { backend: SandboxDetection; reason?: string } {
  if (setting === 'auto') return { backend: detected }
  const wanted: Partial<Record<TerminalSandboxSetting, TerminalSandboxBackend>> = {
    docker: 'docker',
    bwrap: 'bubblewrap',
    'wsl-bwrap': 'wsl-bwrap',
    'sandbox-exec': 'sandbox-exec',
  }
  const backend = wanted[setting]
  if (!backend) return { backend: detected }
  if (detected.backend === backend && detected.available && detected.isolated) return { backend: detected }
  return {
    backend: { backend, available: false, isolated: false, guarantee: `Requested backend ${setting} is not available.` },
    reason: `requested backend ${setting} is not available`,
  }
}

function unsandboxedReason(backend: SandboxDetection): string {
  if (backend.backend === 'windows-job-object') return 'no OS isolation backend is available on Windows (Docker or WSL with bubblewrap is required)'
  if (backend.backend === 'none') return 'no OS isolation backend is detected'
  return `${backend.backend} is not available`
}

function bwrapInteractiveArgs(workspace: string, tempDir: string, network: boolean): string[] {
  const args = [
    '--die-with-parent', '--unshare-all', '--new-session',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64',
    '--proc', '/proc', '--dev', '/dev',
    '--bind', workspace, '/workspace', '--bind', tempDir, '/tmp',
  ]
  if (network) args.push('--share-net', '--ro-bind', '/etc/resolv.conf', '/etc/resolv.conf')
  else args.push('--unshare-net')
  args.push('--chdir', '/workspace', '--', 'sh')
  return args
}

function macInteractiveProfile(workspace: string, tempDir: string, network: boolean): string {
  return `(version 1) (deny default) (allow process*) (allow file-read* (subpath "/usr") (subpath "/bin") (subpath "/lib") (subpath "/System")) (allow file-write* (subpath ${JSON.stringify(workspace)}) (subpath ${JSON.stringify(tempDir)})) ${network ? '(allow network*)' : '(deny network*)'}`
}

/**
 * Build the PTY command for the integrated terminal (#96). Setting 'off' returns the exact
 * legacy spawn (shell path, no args, same env reference when filtering is off). Any requested
 * sandbox that cannot isolate falls back to the normal shell with an explicit banner.
 */
export function buildTerminalShellPlan(input: TerminalShellPlanInput): TerminalShellPlan {
  const env = input.env || process.env
  const platform = input.platform || process.platform
  const filterEnv = input.filterEnv === true
  const legacy = (requested: boolean, backend: TerminalSandboxBackend, banner?: string): TerminalShellPlan => ({
    command: defaultShellFor(platform),
    args: [],
    cwd: input.shellCwd || env.HOME || process.cwd(),
    env: filterEnv ? filterTerminalEnv(env) : env,
    backend,
    isolated: false,
    sandboxRequested: requested,
    ...(banner ? { banner } : {}),
  })
  const setting = normalizeTerminalSandboxSetting(input.setting)
  if (setting === 'off') return legacy(false, 'none')

  const detected = input.detected || detectTerminalSandboxCached()
  const selected = selectTerminalSandboxBackend(setting, detected)
  const backend = selected.backend
  if (!backend.available || !backend.isolated) return legacy(true, backend.backend, `Not sandboxed: ${selected.reason || unsandboxedReason(backend)}`)

  const workspaceRaw = typeof input.workspace === 'string' ? input.workspace.trim() : ''
  if (!workspaceRaw) return legacy(true, backend.backend, 'Not sandboxed: no workspace folder is open')
  const workspace = path.resolve(workspaceRaw)
  if (!fs.existsSync(workspace)) return legacy(true, backend.backend, 'Not sandboxed: the workspace folder is unavailable')
  const tempDir = path.resolve(input.tempDir || defaultSandboxTemp())
  if (!fs.existsSync(tempDir)) {
    try { fs.mkdirSync(tempDir, { recursive: true }) } catch { return legacy(true, backend.backend, 'Not sandboxed: the temporary folder is unavailable') }
  }
  const network = input.network === true
  const base = { cwd: workspace, env: filterTerminalEnv(env), backend: backend.backend, isolated: true, sandboxRequested: true }
  if (backend.backend === 'docker') {
    const name = terminalContainerName(input.termId)
    return {
      ...base,
      command: 'docker',
      containerName: name,
      args: [
        'run', '-it', '--rm', '--pull', 'never', '--name', name, '--init',
        '--network', network ? 'bridge' : 'none', '--user', '1000:1000', '--memory', '1g', '--cpus', '1',
        '-v', `${workspace}:/workspace`, '-v', `${tempDir}:/tmp`, '-w', '/workspace', 'alpine:3.20', 'sh',
      ],
    }
  }
  if (backend.backend === 'bubblewrap') {
    return { ...base, command: 'bwrap', args: bwrapInteractiveArgs(workspace, tempDir, network) }
  }
  if (backend.backend === 'wsl-bwrap' && backend.distro) {
    return { ...base, command: 'wsl.exe', args: ['-d', backend.distro, '--', 'bwrap', ...bwrapInteractiveArgs(wslPath(workspace), wslPath(tempDir), network)] }
  }
  if (backend.backend === 'sandbox-exec') {
    return { ...base, command: 'sandbox-exec', args: ['-p', macInteractiveProfile(workspace, tempDir, network), '/bin/sh'] }
  }
  return legacy(true, backend.backend, `Not sandboxed: ${unsandboxedReason(backend)}`)
}

/** Remove one terminal sandbox container (no-op when it does not exist). */
export function removeTerminalContainer(name: string): void {
  if (!name || !name.startsWith('pit-term-')) return
  if (!commandExists('docker')) return
  try { spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 5000 }) } catch { /* Docker is optional. */ }
}

/** Remove every stale pit-term-* container (startup and app quit). */
export function cleanupTerminalSandboxContainers(): void {
  if (!commandExists('docker')) return
  try {
    const listed = spawnSync('docker', ['ps', '-aq', '--filter', 'name=^pit-term-'], { encoding: 'utf8', timeout: 3000 }).stdout || ''
    const ids = listed.split(/\r?\n/).map((id) => id.trim()).filter(Boolean)
    if (ids.length) spawnSync('docker', ['rm', '-f', ...ids], { stdio: 'ignore', timeout: 5000 })
  } catch { /* Docker is optional. */ }
}

export function cleanupSandboxContainers(): void {
  if (!commandExists('docker')) return
  try {
    const listed = spawnSync('docker', ['ps', '-aq', '--filter', 'name=^pit-sbx-'], { encoding: 'utf8', timeout: 3000 }).stdout || ''
    const ids = listed.split(/\r?\n/).map((id) => id.trim()).filter(Boolean)
    if (ids.length) spawnSync('docker', ['rm', '-f', ...ids], { stdio: 'ignore', timeout: 5000 })
  } catch { /* Docker is optional. */ }
}
