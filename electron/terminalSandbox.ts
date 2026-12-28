import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export type TerminalSandboxMode = 'off' | 'prefer' | 'require'
export type TerminalSandboxBackend = 'windows-job-object' | 'docker' | 'wsl-bwrap' | 'bubblewrap' | 'sandbox-exec' | 'none'
export type TerminalSandboxPolicy = { workspace: string; tempDir: string; network: boolean; mode: TerminalSandboxMode; containerName?: string; /** Active workspace roots from main-process state; all are mounted when more than one is usable. */ roots?: TerminalSandboxRootInput[]; /** Primary root path; its mount is the sandbox working directory. */ primaryRootPath?: string }
export type SandboxDetection = { backend: TerminalSandboxBackend; available: boolean; isolated: boolean; guarantee: string; distro?: string }
export type PreparedSandbox = { command: string; cwd: string; env: NodeJS.ProcessEnv; backend: SandboxDetection; isolated: boolean; guardLabel: 'best-effort' | 'os-isolated'; containerName?: string }
export type TerminalSandboxRootInput = { path?: string; name?: string } | string
export type TerminalSandboxProbes = {
  docker?: () => SandboxDetection
  'wsl-bwrap'?: () => SandboxDetection
  bubblewrap?: () => SandboxDetection
  'sandbox-exec'?: () => SandboxDetection
  dockerImage?: () => boolean
}
export const TERMINAL_SANDBOX_DOCKER_IMAGE = 'alpine:3.20'

function commandExists(command: string): boolean {
  try { return spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [command], { stdio: 'ignore' }).status === 0 } catch { return false }
}
export function dockerImageAvailable(image = TERMINAL_SANDBOX_DOCKER_IMAGE): boolean {
  if (!commandExists('docker')) return false
  try { return spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore', timeout: 1500 }).status === 0 } catch { return false }
}
const TERMINAL_SANDBOX_IMAGE_TTL_MS = 60_000
let dockerImageCache: { at: number; image: string; value: boolean } | null = null

/** Cached `docker image inspect` probe with a bounded timeout. Never pulls the image. */
export function dockerImageProbeCached(image = TERMINAL_SANDBOX_DOCKER_IMAGE, options: { refresh?: boolean; ttlMs?: number } = {}): boolean {
  // Test seam for the smoke script: simulates a missing local image without touching Docker.
  if (process.env.PIT_TERM_SANDBOX_TEST_SEAM === 'missing-docker-image') return false
  const now = Date.now()
  const ttl = options.ttlMs ?? TERMINAL_SANDBOX_IMAGE_TTL_MS
  if (!options.refresh && dockerImageCache && dockerImageCache.image === image && now - dockerImageCache.at < ttl) return dockerImageCache.value
  let value = false
  try { value = dockerImageAvailable(image) } catch { value = false }
  dockerImageCache = { at: Date.now(), image, value }
  return value
}
/** Docker daemon probe only; the local image is checked separately before any container spawn. */
function dockerAvailable(): boolean {
  if (!commandExists('docker')) return false
  try { return spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { stdio: 'ignore', timeout: 1500 }).status === 0 } catch { return false }
}
function wslBwrapDistro(): string | undefined {
  try {
    // A cold WSL distro can take about 2 s to answer, so allow more than the Docker probes.
    // wsl.exe -l -q writes UTF-16LE to a pipe; decode it before reading distro names.
    const buffer = spawnSync('wsl.exe', ['-l', '-q'], { timeout: 5000 }).stdout || Buffer.alloc(0)
    const utf8 = buffer.toString('utf8')
    const listed = (utf8.includes('\u0000') ? buffer.toString('utf16le') : utf8).replace(/\u0000/g, '')
    for (const distro of listed.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
      const probe = spawnSync('wsl.exe', ['-d', distro, '--', 'sh', '-lc', 'command -v bwrap'], { encoding: 'utf8', timeout: 5000 })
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
  extraWorkspaces: string[] = [],
): boolean {
  const absoluteTargets = command.match(/(?:>|>>|set-content|out-file)\s*["']?([A-Za-z]:\\[^"'\s]+|\/[A-Za-z0-9._/-][^\s"']*)/ig)
    ?.map((value) => value.replace(/^(?:>|>>|set-content|out-file)\s*["']?/i, '')) || []
  if (!absoluteTargets.length) return false
  const normalizedWorkspace = path.resolve(workspace).toLowerCase().replace(/[\\/]$/, '')
  const normalizedTemp = path.resolve(tempDir).toLowerCase().replace(/[\\/]$/, '')
  const normalizedExtra = extraWorkspaces.map((item) => path.resolve(item).toLowerCase().replace(/[\\/]$/, ''))
  return absoluteTargets.some((target) => {
    const normalized = target.toLowerCase().replace(/[\\/;]+$/g, '')
    if (isolatedBackend && (normalized === '/workspace' || normalized.startsWith('/workspace/') || normalized === '/tmp' || normalized.startsWith('/tmp/'))) {
      return false
    }
    return !pathIsInsideRoot(normalized, normalizedWorkspace) && !pathIsInsideRoot(normalized, normalizedTemp) && !normalizedExtra.some((root) => pathIsInsideRoot(normalized, root))
  })
}

function shellQuote(value: string): string { return `'${value.replace(/'/g, `'"'"'`)}'` }
function wslPath(value: string): string {
  const normalized = path.win32.normalize(value).replace(/\\/g, '/')
  return normalized[0] && normalized[1] === ':' ? `/mnt/${normalized[0].toLowerCase()}${normalized.slice(2)}` : normalized
}
function buildBwrap(policy: TerminalSandboxPolicy, command: string, mounts: SandboxMount[], cwdMount: string): string {
  const binds = ['--ro-bind /usr /usr', '--ro-bind-try /bin /bin', '--ro-bind /lib /lib', '--ro-bind-try /lib64 /lib64', '--proc /proc', '--dev /dev', ...mounts.map((item) => `--bind ${shellQuote(item.path)} ${item.mount}`), `--bind ${shellQuote(policy.tempDir)} /tmp`]
  if (policy.network) binds.push('--share-net', '--ro-bind /etc/resolv.conf /etc/resolv.conf')
  else binds.push('--unshare-net')
  return `bwrap --die-with-parent --unshare-all --new-session ${binds.join(' ')} --chdir ${cwdMount} -- sh -lc ${shellQuote(command)}`
}
function dockerQuote(value: string): string { return `"${value.replace(/"/g, '\\"')}"` }
function buildDocker(policy: TerminalSandboxPolicy, command: string, mounts: SandboxMount[], cwdMount: string): string {
  const name = policy.containerName || `pit-sbx-${Date.now().toString(36)}`
  const volumes = [...mounts.map((item) => `-v ${dockerQuote(`${item.path}:${item.mount}`)}`), `-v ${dockerQuote(`${policy.tempDir}:/tmp`)}`].join(' ')
  return `docker run --rm --pull never --name ${name} --init --network ${policy.network ? 'bridge' : 'none'} --user 1000:1000 --memory 1g --cpus 1 ${volumes} -w ${cwdMount} alpine:3.20 sh -lc ${dockerQuote(command)}`
}
function buildWsl(policy: TerminalSandboxPolicy, command: string, distro: string, mounts: SandboxMount[], cwdMount: string): string {
  const wslMounts = mounts.map((item) => ({ ...item, path: wslPath(item.path) }))
  const inner = buildBwrap({ ...policy, tempDir: wslPath(policy.tempDir) }, command, wslMounts, cwdMount)
  return `wsl.exe -d ${shellQuote(distro)} -- sh -lc ${shellQuote(inner)}`
}
/**
 * Deny-by-default macOS profile. sandbox-exec matches resolved paths, so /var and /tmp
 * (symlinks to /private/...) are resolved before they go into the profile. Reads stay
 * limited to system folders, /dev, /private/etc, and the workspace roots and temp folder;
 * writes stay limited to the roots, temp, /dev/null and /dev/tty. File metadata is readable
 * so the shell can resolve paths, but file contents outside the roots stay denied.
 */
function macSandboxProfile(roots: SandboxMount[], tempDir: string, network: boolean): string {
  const resolvePath = (value: string): string => {
    const resolved = path.resolve(value)
    try { return fs.realpathSync(resolved) } catch { return resolved }
  }
  const rootPaths = [...new Set(roots.map((root) => resolvePath(root.path)))]
  const tempPath = resolvePath(tempDir)
  const readPaths = [...new Set(['/usr', '/bin', '/lib', '/System', '/private/etc', '/dev', ...rootPaths, tempPath])]
  const writePaths = [...new Set([...rootPaths, tempPath])]
  const reads = readPaths.map((item) => `(subpath ${JSON.stringify(item)})`).join(' ')
  const writes = [...writePaths.map((item) => `(subpath ${JSON.stringify(item)})`), '(literal "/dev/null")', '(literal "/dev/tty")'].join(' ')
  return `(version 1) (deny default) (allow process-exec) (allow process-fork) (allow signal) (allow sysctl-read) (allow file-read-metadata) (allow file-read* ${reads}) (allow file-write* ${writes}) ${network ? '(allow network*)' : '(deny network*)'}`
}

function buildMac(policy: TerminalSandboxPolicy, command: string, mounts: SandboxMount[]): string {
  const profile = macSandboxProfile(mounts, policy.tempDir, policy.network)
  return `sandbox-exec -p ${shellQuote(profile)} /bin/sh -lc ${shellQuote(command)}`
}

export function prepareSandbox(policy: TerminalSandboxPolicy, command: string, detected?: SandboxDetection): PreparedSandbox | { error: string } {
  const backend = detected || detectTerminalSandbox()
  if (policy.mode === 'require' && (!backend.available || !backend.isolated)) return { error: 'Terminal sandbox is required, but no OS isolation backend is available.' }
  if (policy.network === false && blockedNetworkCommand(command)) return { error: 'Network access is disabled for this terminal task.' }
  const tempDir = path.resolve(policy.tempDir)
  // Defensive check: a home folder or drive/filesystem root is never a sandbox mount, and
  // missing roots are skipped. All usable workspace roots are mounted, not only the primary.
  const roots: TerminalSandboxRootInput[] = Array.isArray(policy.roots) && policy.roots.length ? policy.roots : [{ path: policy.workspace }]
  const resolved = resolveSandboxRoots({ roots, primaryRootPath: policy.primaryRootPath || policy.workspace }, process.env)
  if (!resolved.mounts.length) return { error: 'Sandbox workspace is unavailable.' }
  // One root keeps the existing /workspace mount; several roots use /workspace/<rootName>-<pathHash> like the terminal.
  const mounts: SandboxMount[] = resolved.named ? resolved.mounts : [{ ...resolved.mounts[0], mount: '/workspace' }]
  const workspace = mounts[0].path
  const cwdMount = mounts[0].mount
  if (!fs.existsSync(tempDir)) { try { fs.mkdirSync(tempDir, { recursive: true }) } catch { return { error: 'Sandbox temporary directory is unavailable.' } } }
  // Best-effort redirect/path guard. Isolated backends remount each root under /workspace
  // and temp at /tmp, so those container paths are allowed; host absolute paths still must
  // stay under one of the real root directories or the temp directory.
  if (redirectTargetsOutsideWorkspace(command, workspace, tempDir, backend.isolated, mounts.slice(1).map((item) => item.path))) {
    return { error: 'Workspace-only policy blocked a path outside the workspace.' }
  }
  const base = { cwd: workspace, env: filterTerminalEnv(process.env), backend, isolated: backend.isolated, guardLabel: backend.isolated ? 'os-isolated' as const : 'best-effort' as const, containerName: backend.backend === 'docker' && policy.mode !== 'off' ? policy.containerName : undefined }
  if (policy.mode === 'off') return { command, ...base }
  if (backend.backend === 'bubblewrap') return { command: buildBwrap({ ...policy, tempDir }, command, mounts, cwdMount), ...base }
  if (backend.backend === 'docker') return { command: buildDocker({ ...policy, tempDir }, command, mounts, cwdMount), ...base }
  if (backend.backend === 'wsl-bwrap' && backend.distro) return { command: buildWsl({ ...policy, tempDir }, command, backend.distro, mounts, cwdMount), ...base }
  if (backend.backend === 'sandbox-exec') return { command: buildMac({ ...policy, tempDir }, command, mounts), ...base }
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
  dockerImageCache = null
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

/** Random id for this app run; container names and cleanup stay within one app instance. */
const TERMINAL_RUN_ID = crypto.randomBytes(4).toString('hex')

/** Container name prefix for every terminal sandbox of this app run: pit-term-<pid>-<runId>- */
export function terminalRunPrefix(): string {
  return `pit-term-${process.pid}-${TERMINAL_RUN_ID}-`
}

export function terminalContainerName(termId: string): string {
  const safe = String(termId || '').replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^-+/, '').slice(0, 40)
  return `${terminalRunPrefix()}${safe || 'terminal'}`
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
  /** Folder the shell shows as its working directory (a sandbox mount for Docker, bubblewrap and WSL). */
  openedIn?: string
  /** Host workspace root to sandbox mount path map (empty for sandbox-exec and unsandboxed shells). */
  mounts?: Array<{ path: string; mount: string }>
}

export type TerminalShellPlanInput = {
  setting: TerminalSandboxSetting
  termId: string
  /** Legacy single workspace path; used only when `roots` is not supplied. */
  workspace?: string | null
  /** Active workspace roots from main-process state; each is mounted at /workspace/<rootName>-<pathHash>. */
  roots?: TerminalSandboxRootInput[] | null
  /** Primary root path; its mount is the sandbox working directory. */
  primaryRootPath?: string | null
  tempDir?: string
  network?: boolean
  /** Legacy interactive cwd (used when the shell is not sandboxed). */
  shellCwd?: string
  filterEnv?: boolean
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** Test seam: skip live detection and use this backend result. */
  detected?: SandboxDetection
  /** Test seam: override backend and Docker image probes. */
  probes?: TerminalSandboxProbes
}

/** Probe one explicit backend directly; never compare it with the auto-detected backend. */
export function probeTerminalSandboxBackend(
  backend: TerminalSandboxBackend,
  probes?: TerminalSandboxProbes,
): SandboxDetection {
  const custom = probes ? (probes[backend as keyof TerminalSandboxProbes] as (() => SandboxDetection) | undefined) : undefined
  if (typeof custom === 'function') return custom()
  const unavailable = (guarantee: string): SandboxDetection => ({ backend, available: false, isolated: false, guarantee })
  if (backend === 'docker') {
    if (!dockerAvailable()) return unavailable('Docker is not available.')
    return { backend: 'docker', available: true, isolated: true, guarantee: 'Docker container isolation with workspace bind mounts, non-root user, CPU/memory limits, and network policy.' }
  }
  if (backend === 'wsl-bwrap') {
    const distro = wslBwrapDistro()
    if (!distro) return unavailable('WSL with bubblewrap is not available.')
    return { backend: 'wsl-bwrap', available: true, isolated: true, distro, guarantee: 'WSL2 bubblewrap isolation with workspace/temp bind mounts and network namespace policy.' }
  }
  if (backend === 'bubblewrap') {
    if (!commandExists('bwrap')) return unavailable('bubblewrap (bwrap) is not installed.')
    return { backend: 'bubblewrap', available: true, isolated: true, guarantee: 'Bubblewrap OS isolation with all namespaces unshared and workspace/temp bind mounts.' }
  }
  if (backend === 'sandbox-exec') {
    if (!commandExists('sandbox-exec')) return unavailable('sandbox-exec is not available.')
    return { backend: 'sandbox-exec', available: true, isolated: true, guarantee: 'Deny-by-default macOS profile with workspace/temp writes and policy-controlled network.' }
  }
  return unavailable('No OS isolation backend detected.')
}

/** Explicit backend setting or auto; an explicit backend checks its own availability and is never silently replaced. */
export function selectTerminalSandboxBackend(
  setting: TerminalSandboxSetting,
  detected: SandboxDetection,
  probes?: TerminalSandboxProbes,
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
  const probed = probeTerminalSandboxBackend(backend, probes)
  if (probed.available && probed.isolated) return { backend: probed }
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

type SandboxMount = { path: string; name: string; mount: string }

function samePathKey(a: string, b: string): boolean {
  const left = path.resolve(a).replace(/[\\/]+$/, '')
  const right = path.resolve(b).replace(/[\\/]+$/, '')
  return process.platform === 'win32' || process.platform === 'darwin' ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** True for a drive/filesystem root or the user's home folder: never a sandbox mount. */
function isUnsafeSandboxRoot(rootPath: string, env: NodeJS.ProcessEnv): boolean {
  const resolved = path.resolve(rootPath)
  if (path.dirname(resolved) === resolved) return true
  if (/^[A-Za-z]:[\\/]?$/.test(rootPath.trim())) return true
  if (resolved === '/' || resolved === '\\') return true
  const homes = [os.homedir(), env.HOME, env.USERPROFILE, process.env.HOME, process.env.USERPROFILE]
  for (const home of homes) {
    if (typeof home === 'string' && home.trim() && samePathKey(resolved, home)) return true
  }
  return false
}

/**
 * Stable sandbox mount folder name: a safe root label plus a short hash of the full
 * root path. The same folder keeps the same mount when the root order changes.
 */
export function sandboxRootMountName(raw: string | undefined, rootPath: string): string {
  const base = String(raw || '').trim() || path.basename(path.resolve(rootPath))
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').replace(/[-.]+$/, '').slice(0, 48)
  const label = cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'root'
  const key = path.resolve(rootPath).replace(/\\/g, '/').replace(/\/+$/, '')
  const normalized = process.platform === 'win32' || process.platform === 'darwin' ? key.toLowerCase() : key
  const hash = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 8)
  return `${label}-${hash}`
}

/** Only active workspace roots from main-process state become mounts; renderer cwd is never used. */
function resolveSandboxRoots(
  input: Pick<TerminalShellPlanInput, 'roots' | 'workspace' | 'primaryRootPath'>,
  env: NodeJS.ProcessEnv,
): { mounts: SandboxMount[]; reason?: 'none' | 'unavailable'; named: boolean } {
  const rawList: TerminalSandboxRootInput[] = Array.isArray(input.roots) && input.roots.length
    ? input.roots
    : (typeof input.workspace === 'string' && input.workspace.trim() ? [input.workspace] : [])
  if (!rawList.length) return { mounts: [], reason: 'none', named: false }
  const entries: Array<{ path: string; name?: string }> = []
  for (const item of rawList) {
    const rawPath = typeof item === 'string' ? item : item?.path
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue
    const resolved = path.resolve(rawPath.trim())
    if (isUnsafeSandboxRoot(resolved, env)) continue
    entries.push({ path: resolved, name: typeof item === 'string' ? undefined : item?.name })
  }
  if (!entries.length) return { mounts: [], reason: 'none', named: false }
  const primaryRaw = typeof input.primaryRootPath === 'string' && input.primaryRootPath.trim() ? path.resolve(input.primaryRootPath.trim()) : null
  if (primaryRaw) {
    const index = entries.findIndex((entry) => samePathKey(entry.path, primaryRaw))
    if (index > 0) entries.unshift(...entries.splice(index, 1))
  }
  const mounts: SandboxMount[] = []
  for (const entry of entries) {
    let stat: fs.Stats | null = null
    try { stat = fs.statSync(entry.path) } catch { stat = null }
    if (!stat?.isDirectory()) continue
    const name = sandboxRootMountName(entry.name, entry.path)
    mounts.push({ path: entry.path, name, mount: `/workspace/${name}` })
  }
  if (!mounts.length) return { mounts: [], reason: 'unavailable', named: entries.length > 1 }
  return { mounts, named: entries.length > 1 }
}

function bwrapInteractiveArgs(roots: SandboxMount[], tempDir: string, network: boolean): string[] {
  const args = [
    '--die-with-parent', '--unshare-all', '--new-session',
    '--ro-bind', '/usr', '/usr', '--ro-bind-try', '/bin', '/bin', '--ro-bind', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
    '--proc', '/proc', '--dev', '/dev',
    ...roots.flatMap((root) => ['--bind', root.path, root.mount]),
    '--bind', tempDir, '/tmp',
  ]
  if (network) args.push('--share-net', '--ro-bind', '/etc/resolv.conf', '/etc/resolv.conf')
  else args.push('--unshare-net')
  args.push('--chdir', roots[0].mount, '--', 'sh')
  return args
}

function dockerInteractiveArgs(roots: SandboxMount[], tempDir: string, network: boolean, name: string): string[] {
  return [
    'run', '-it', '--rm', '--pull', 'never', '--name', name, '--init',
    '--network', network ? 'bridge' : 'none', '--user', '1000:1000', '--memory', '1g', '--cpus', '1',
    ...roots.flatMap((root) => ['-v', `${root.path}:${root.mount}`]),
    '-v', `${tempDir}:/tmp`, '-w', roots[0].mount, TERMINAL_SANDBOX_DOCKER_IMAGE, 'sh',
  ]
}

/**
 * Build the PTY command for the integrated terminal (#96). Setting 'off' returns the exact
 * legacy spawn (shell path, no args, same env reference when filtering is off). Any requested
 * sandbox that cannot isolate falls back to the normal shell with an explicit banner.
 * Only active workspace roots from main-process state are mounted, each at /workspace/<name>-<pathHash>.
 */
function existingDirectory(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const resolved = path.resolve(value.trim())
  try { return fs.statSync(resolved).isDirectory() ? resolved : null } catch { return null }
}

/** Existing folder for an unsandboxed shell when the primary root folder is missing. */
function fallbackShellCwd(input: TerminalShellPlanInput, env: NodeJS.ProcessEnv, missingPrimary: string): string {
  const roots = Array.isArray(input.roots) ? input.roots.map((item) => (typeof item === 'string' ? item : item?.path)) : []
  for (const candidate of [input.shellCwd, ...roots, input.workspace, env.HOME]) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue
    const resolved = path.resolve(candidate.trim())
    if (samePathKey(resolved, missingPrimary)) continue
    if (existingDirectory(resolved)) return resolved
  }
  return process.cwd()
}

export function buildTerminalShellPlan(input: TerminalShellPlanInput): TerminalShellPlan {
  const env = input.env || process.env
  const platform = input.platform || process.platform
  const filterEnv = input.filterEnv === true
  const primaryPath = typeof input.primaryRootPath === 'string' && input.primaryRootPath.trim() ? path.resolve(input.primaryRootPath.trim()) : null
  const missingPrimary = primaryPath !== null && !existingDirectory(primaryPath) ? primaryPath : null
  const withMissingNotice = (openedIn: string, banner?: string): string | undefined => {
    if (!missingPrimary) return banner
    const notice = `Workspace folder not found: ${missingPrimary}. The terminal opened in ${openedIn}.`
    return banner ? `${notice} ${banner}` : notice
  }
  const legacy = (requested: boolean, backend: TerminalSandboxBackend, banner?: string): TerminalShellPlan => {
    const cwd = missingPrimary ? fallbackShellCwd(input, env, missingPrimary) : (input.shellCwd || env.HOME || process.cwd())
    const finalBanner = withMissingNotice(cwd, banner)
    return {
      command: defaultShellFor(platform),
      args: [],
      cwd,
      env: filterEnv ? filterTerminalEnv(env) : env,
      backend,
      isolated: false,
      sandboxRequested: requested,
      ...(finalBanner ? { banner: finalBanner } : {}),
    }
  }
  const setting = normalizeTerminalSandboxSetting(input.setting)
  if (setting === 'off') return legacy(false, 'none')

  const detected = input.detected || detectTerminalSandboxCached()
  const selected = selectTerminalSandboxBackend(setting, detected, input.probes)
  const backend = selected.backend
  if (!backend.available || !backend.isolated) return legacy(true, backend.backend, `Not sandboxed: ${selected.reason || unsandboxedReason(backend)}`)

  const resolved = resolveSandboxRoots(input, env)
  if (!resolved.mounts.length) {
    return legacy(true, backend.backend, resolved.reason === 'none'
      ? 'Not sandboxed: no workspace folder is open'
      : 'Not sandboxed: the workspace folder is unavailable')
  }
  const roots = resolved.mounts
  if (backend.backend === 'docker') {
    const imageReady = input.probes?.dockerImage ? input.probes.dockerImage() : dockerImageProbeCached(TERMINAL_SANDBOX_DOCKER_IMAGE)
    if (!imageReady) return legacy(true, 'docker', `Not sandboxed: Docker image ${TERMINAL_SANDBOX_DOCKER_IMAGE} is not present (run: docker pull ${TERMINAL_SANDBOX_DOCKER_IMAGE})`)
  }
  const tempDir = path.resolve(input.tempDir || defaultSandboxTemp())
  if (!fs.existsSync(tempDir)) {
    try { fs.mkdirSync(tempDir, { recursive: true }) } catch { return legacy(true, backend.backend, 'Not sandboxed: the temporary folder is unavailable') }
  }
  const network = input.network === true
  const openedMount = backend.backend === 'sandbox-exec' ? roots[0].path : roots[0].mount
  const banner = withMissingNotice(openedMount)
  const mounts = backend.backend === 'sandbox-exec' ? [] : roots.map((root) => ({ path: root.path, mount: root.mount }))
  const base = {
    cwd: roots[0].path, env: filterTerminalEnv(env), backend: backend.backend, isolated: true, sandboxRequested: true,
    ...(mounts.length ? { openedIn: openedMount, mounts } : {}),
    ...(banner ? { banner } : {}),
  }
  if (backend.backend === 'docker') {
    const name = terminalContainerName(input.termId)
    return { ...base, command: 'docker', containerName: name, args: dockerInteractiveArgs(roots, tempDir, network, name) }
  }
  if (backend.backend === 'bubblewrap') {
    return { ...base, command: 'bwrap', args: bwrapInteractiveArgs(roots, tempDir, network) }
  }
  if (backend.backend === 'wsl-bwrap' && backend.distro) {
    const wslRoots = roots.map((root) => ({ ...root, path: wslPath(root.path) }))
    return { ...base, command: 'wsl.exe', args: ['-d', backend.distro, '--', 'bwrap', ...bwrapInteractiveArgs(wslRoots, wslPath(tempDir), network)] }
  }
  if (backend.backend === 'sandbox-exec') {
    return { ...base, command: 'sandbox-exec', args: ['-p', macSandboxProfile(roots, tempDir, network), '/bin/sh'] }
  }
  return legacy(true, backend.backend, `Not sandboxed: ${unsandboxedReason(backend)}`)
}

/** Remove one terminal sandbox container of this app run (no-op for missing or other-run names). */
export function removeTerminalContainer(name: string): void {
  if (!name || !name.startsWith(terminalRunPrefix())) return
  if (!commandExists('docker')) return
  try { spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 5000 }) } catch { /* Docker is optional. */ }
}

/** True when a process id still exists (EPERM means it exists but is owned by another user). */
function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (err: any) { return err?.code === 'EPERM' }
}

/**
 * Remove stale pit-term-* containers left by an app run whose process is gone.
 * Live containers of another running instance, and containers without an owner pid, are kept.
 */
export function cleanupStaleTerminalSandboxContainers(): void {
  if (!commandExists('docker')) return
  try {
    const listed = spawnSync('docker', ['ps', '-aq', '--filter', 'name=^pit-term-', '--format', '{{.ID}} {{.Names}}'], { encoding: 'utf8', timeout: 3000 }).stdout || ''
    const stale = listed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).flatMap((line) => {
      const [id, name] = line.split(/\s+/)
      const match = /^pit-term-(\d+)-[0-9a-f]+-/.exec(name || '')
      if (!id || !match || processAlive(Number(match[1]))) return []
      return [id]
    })
    if (stale.length) spawnSync('docker', ['rm', '-f', ...stale], { stdio: 'ignore', timeout: 5000 })
  } catch { /* Docker is optional. */ }
}

/** Remove every pit-term-* container of this app run (app quit). */
export function cleanupTerminalSandboxContainers(): void {
  if (!commandExists('docker')) return
  try {
    const listed = spawnSync('docker', ['ps', '-aq', '--filter', `name=^${terminalRunPrefix()}`], { encoding: 'utf8', timeout: 3000 }).stdout || ''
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
