// @vitest-environment node
/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Integrated terminal sandbox coverage (#96): default spawn unchanged, per-backend
 * argv, unavailable backend banner, env filtering, workspace-only mounts, cleanup.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  spawn: vi.fn(),
  spawnSync: vi.fn(),
  childSpawn: vi.fn(),
  approval: { action: 'approve' } as { action: string },
  settings: {} as Record<string, unknown>,
  ptyInstances: [] as Array<{ onExitCb?: (event: { exitCode: number }) => void; kill: ReturnType<typeof vi.fn> }>,
}))

vi.mock('electron', () => ({
  app: { on: () => {}, getPath: () => os.tmpdir(), isPackaged: false },
  ipcMain: {
    handle: (channel: string, fn: (...args: any[]) => any) => { mocks.handlers.set(channel, fn) },
    removeHandler: () => {},
  },
  BrowserWindow: class {
    static fromWebContents() { return null }
  },
}))
vi.mock('node-pty', () => ({
  spawn: (...args: any[]) => {
    mocks.spawn(...args)
    const instance = {
      onExitCb: undefined as undefined | ((event: { exitCode: number }) => void),
      kill: vi.fn(),
      write: vi.fn(),
      resize: vi.fn(),
      onData: vi.fn(),
      onExit: (cb: (event: { exitCode: number }) => void) => { instance.onExitCb = cb },
    }
    mocks.ptyInstances.push(instance)
    return instance
  },
}))
vi.mock('node:child_process', () => ({
  spawnSync: (...args: any[]) => mocks.spawnSync(...args),
  spawn: (...args: any[]) => mocks.childSpawn(...args),
}))
vi.mock('../approvalDialog', () => ({
  confirmAgentAction: vi.fn(async () => mocks.approval),
}))
vi.mock('../handlers/settings', () => ({
  loadRuntimeSettings: async () => mocks.settings,
}))

import {
  buildTerminalShellPlan,
  cleanupStaleTerminalSandboxContainers,
  cleanupTerminalSandboxContainers,
  detectTerminalSandboxCached,
  normalizeTerminalSandboxSetting,
  removeTerminalContainer,
  resetTerminalSandboxDetectionCache,
  sandboxRootMountName,
  terminalContainerName,
  terminalRunPrefix,
  type SandboxDetection,
} from '../terminalSandbox'
import { prepareSandboxImage, registerTerminalHandlers, SANDBOX_IMAGE_PREPARE_TIMEOUT_MS } from '../handlers/terminal'

function fakeDockerChild() {
  const child = new EventEmitter() as any
  child.stderr = new EventEmitter()
  child.kill = vi.fn()
  return child
}

// Mirrors terminalSandbox.ts wslPath for the WSL argv assertion.
function wslPathForTest(winPath: string): string {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(winPath)
  if (!match) return winPath.replace(/\\/g, '/')
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`
}

const cleanups: string[] = []
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanups.push(dir)
  return dir
}

const dockerDetected: SandboxDetection = { backend: 'docker', available: true, isolated: true, guarantee: 'docker' }
const bwrapDetected: SandboxDetection = { backend: 'bubblewrap', available: true, isolated: true, guarantee: 'bwrap' }
const wslDetected: SandboxDetection = { backend: 'wsl-bwrap', available: true, isolated: true, distro: 'Ubuntu', guarantee: 'wsl' }
const macDetected: SandboxDetection = { backend: 'sandbox-exec', available: true, isolated: true, guarantee: 'mac' }
const jobDetected: SandboxDetection = { backend: 'windows-job-object', available: true, isolated: false, guarantee: 'resource-limits fallback label only' }
const noneDetected: SandboxDetection = { backend: 'none', available: false, isolated: false, guarantee: 'none' }

const SECRET_ENV = { PATH: '/usr/bin', HOME: '/home/tester', USERPROFILE: 'C:\\Users\\tester', OPENAI_API_KEY: 'sk-secret', GH_TOKEN: 'ghp-secret', SAFE_VALUE: 'ok' }

afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  resetTerminalSandboxDetectionCache()
})

describe('terminal sandbox setting and detection (#96)', () => {
  it('defaults unknown or missing settings to off and accepts only known values', () => {
    expect(normalizeTerminalSandboxSetting(undefined)).toBe('off')
    expect(normalizeTerminalSandboxSetting('bogus')).toBe('off')
    expect(normalizeTerminalSandboxSetting('auto')).toBe('auto')
    expect(normalizeTerminalSandboxSetting('docker')).toBe('docker')
    expect(normalizeTerminalSandboxSetting('bwrap')).toBe('bwrap')
    expect(normalizeTerminalSandboxSetting('wsl-bwrap')).toBe('wsl-bwrap')
    expect(normalizeTerminalSandboxSetting('sandbox-exec')).toBe('sandbox-exec')
  })

  it('caches detection results until the TTL expires or the cache is reset', () => {
    resetTerminalSandboxDetectionCache()
    const first = detectTerminalSandboxCached({ ttlMs: 60_000 })
    const second = detectTerminalSandboxCached({ ttlMs: 60_000 })
    expect(second).toBe(first)
    const refreshed = detectTerminalSandboxCached({ refresh: true })
    expect(refreshed).toBeTruthy()
  })
})

describe('buildTerminalShellPlan (#96)', () => {
  it('keeps the legacy spawn exactly unchanged when off', () => {
    const env = { ...SECRET_ENV }
    const plan = buildTerminalShellPlan({ setting: 'off', termId: 'term-1', workspace: '/work', env, shellCwd: '/work', platform: 'linux' })
    expect(plan).toEqual({
      command: 'bash',
      args: [],
      cwd: '/work',
      env,
      backend: 'none',
      isolated: false,
      sandboxRequested: false,
    })
    expect(plan.env).toBe(env)
    const win = buildTerminalShellPlan({ setting: 'off', termId: 'term-1', shellCwd: 'C:\\work', platform: 'win32' })
    expect(win.command).toBe('powershell.exe')
    expect(win.args).toEqual([])
  })

  it('builds exact Docker argv: -it --rm, workspace-only mounts, no privileged, no docker socket, filtered env', () => {
    const workspace = tempDir('pit-term-ws-')
    const temp = tempDir('pit-term-tmp-')
    const plan = buildTerminalShellPlan({
      setting: 'auto', termId: 'term-1', workspace, tempDir: temp, network: false,
      env: SECRET_ENV, detected: dockerDetected, probes: { dockerImage: () => true }, platform: 'linux',
    })
    const wsMount = `/workspace/${sandboxRootMountName(path.basename(workspace), workspace)}`
    const containerName = terminalContainerName('term-1')
    expect(plan.command).toBe('docker')
    expect(plan.containerName).toBe(containerName)
    expect(containerName).toBe(`${terminalRunPrefix()}term-1`)
    expect(containerName).toMatch(new RegExp(`^pit-term-${process.pid}-[0-9a-f]{8}-term-1$`))
    expect(plan.args).toEqual([
      'run', '-it', '--rm', '--pull', 'never', '--name', containerName, '--init',
      '--network', 'none', '--user', '1000:1000', '--memory', '1g', '--cpus', '1',
      '-v', `${workspace}:${wsMount}`, '-v', `${temp}:/tmp`, '-w', wsMount, 'alpine:3.20', 'sh',
    ])
    expect(plan.args).not.toContain('--privileged')
    expect(plan.args.join(' ')).not.toContain('docker.sock')
    expect(plan.args.join(' ')).not.toContain('/home/tester')
    expect(plan.args.join(' ')).not.toContain('C:\\Users\\tester')
    expect(plan.isolated).toBe(true)
    expect(plan.banner).toBeUndefined()
    expect(plan.cwd).toBe(workspace)
    expect(plan.env.OPENAI_API_KEY).toBeUndefined()
    expect(plan.env.GH_TOKEN).toBeUndefined()
    expect(plan.env.SAFE_VALUE).toBe('ok')
    expect(plan.env.PATH).toBe('/usr/bin')
  })

  it('builds exact bubblewrap argv with workspace and temp binds only and network policy', () => {
    const workspace = tempDir('pit-term-ws-')
    const temp = tempDir('pit-term-tmp-')
    const offline = buildTerminalShellPlan({ setting: 'auto', termId: 'term-2', workspace, tempDir: temp, network: false, env: SECRET_ENV, detected: bwrapDetected, platform: 'linux' })
    const wsMount = `/workspace/${sandboxRootMountName(path.basename(workspace), workspace)}`
    expect(offline.command).toBe('bwrap')
    expect(offline.args).toEqual([
      '--die-with-parent', '--unshare-all', '--new-session',
      '--ro-bind', '/usr', '/usr', '--ro-bind-try', '/bin', '/bin', '--ro-bind', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
      '--proc', '/proc', '--dev', '/dev',
      '--bind', workspace, wsMount, '--bind', temp, '/tmp',
      '--unshare-net', '--chdir', wsMount, '--', 'sh',
    ])
    expect(offline.args.join(' ')).not.toContain('/home/tester')
    const online = buildTerminalShellPlan({ setting: 'auto', termId: 'term-2', workspace, tempDir: temp, network: true, env: SECRET_ENV, detected: bwrapDetected, platform: 'linux' })
    expect(online.args).toContain('--share-net')
    expect(online.args).toContain('/etc/resolv.conf')
    expect(online.args).not.toContain('--unshare-net')
  })

  it('builds exact WSL + bubblewrap argv and macOS sandbox-exec argv', () => {
    const workspace = tempDir('pit-term-ws-')
    const temp = tempDir('pit-term-tmp-')
    const wslWs = 'D:\\work\\repo'
    const wsMount = `/workspace/${sandboxRootMountName(path.basename(workspace), workspace)}`
    // Use this machine's real temp folders as workspace/temp so the existence check passes on any OS.
    const wsl = buildTerminalShellPlan({ setting: 'auto', termId: 'term-3', workspace, tempDir: temp, network: false, env: SECRET_ENV, detected: wslDetected, platform: 'win32' })
    expect(wsl.command).toBe('wsl.exe')
    expect(wsl.args.slice(0, 3)).toEqual(['-d', 'Ubuntu', '--'])
    expect(wsl.args[3]).toBe('bwrap')
    const bindIndex = wsl.args.indexOf('--bind')
    if (process.platform === 'win32') {
      expect(wsl.args[bindIndex + 1]).toMatch(/^\/mnt\/[a-z]\//)
      expect(wsl.args[bindIndex + 1]).toContain(path.basename(workspace))
    } else {
      expect(wsl.args[bindIndex + 1]).toBe(workspace)
    }
    expect(wsl.args[bindIndex + 2]).toBe(wsMount)
    expect(wsl.args[wsl.args.indexOf('--chdir') + 1]).toBe(wsMount)
    expect(wslPathForTest(wslWs)).toMatch(/^\/mnt\/d\/work\/repo$/)
    expect(wsl.args).toContain('--unshare-net')
    expect(wsl.isolated).toBe(true)

    const mac = buildTerminalShellPlan({ setting: 'auto', termId: 'term-4', workspace, tempDir: temp, network: false, env: SECRET_ENV, detected: macDetected, platform: 'darwin' })
    expect(mac.command).toBe('sandbox-exec')
    expect(mac.args[0]).toBe('-p')
    expect(mac.args[2]).toBe('/bin/sh')
    expect(mac.args[1]).toContain(`(subpath ${JSON.stringify(fs.realpathSync(workspace))})`)
    expect(mac.args[1]).toContain(`(subpath ${JSON.stringify(fs.realpathSync(temp))})`)
    expect(mac.args[1]).toContain('(deny network*)')
    expect(mac.args[1]).not.toContain('/home/tester')
  })

  it('falls back to the normal shell with a visible "Not sandboxed" banner and never claims isolation', () => {
    const env = { ...SECRET_ENV }
    const job = buildTerminalShellPlan({ setting: 'auto', termId: 'term-5', workspace: '/work', shellCwd: '/work', env, detected: jobDetected, platform: 'win32' })
    expect(job.command).toBe('powershell.exe')
    expect(job.args).toEqual([])
    expect(job.isolated).toBe(false)
    expect(job.backend).toBe('windows-job-object')
    expect(job.banner).toBe('Not sandboxed: no OS isolation backend is available on Windows (Docker or WSL with bubblewrap is required)')
    expect(job.env).toBe(env)

    const none = buildTerminalShellPlan({ setting: 'auto', termId: 'term-6', workspace: '/work', shellCwd: '/work', detected: noneDetected, platform: 'linux' })
    expect(none.isolated).toBe(false)
    expect(none.banner).toBe('Not sandboxed: no OS isolation backend is detected')

    const requested = buildTerminalShellPlan({ setting: 'docker', termId: 'term-7', workspace: '/work', shellCwd: '/work', detected: noneDetected, probes: { docker: () => ({ backend: 'docker', available: false, isolated: false, guarantee: 'down' }) }, platform: 'linux' })
    expect(requested.isolated).toBe(false)
    expect(requested.backend).toBe('docker')
    expect(requested.banner).toBe('Not sandboxed: requested backend docker is not available')
    expect(requested.banner?.startsWith('Not sandboxed: ')).toBe(true)

    const noWorkspace = buildTerminalShellPlan({ setting: 'auto', termId: 'term-8', workspace: '', shellCwd: '/work', detected: dockerDetected, platform: 'linux' })
    expect(noWorkspace.isolated).toBe(false)
    expect(noWorkspace.banner).toBe('Not sandboxed: no workspace folder is open')
  })

  it('sanitizes terminal container names and scopes them to this app run', () => {
    expect(terminalContainerName('term-1')).toBe(`${terminalRunPrefix()}term-1`)
    expect(terminalContainerName('a b/c')).toBe(`${terminalRunPrefix()}a-b-c`)
    expect(terminalContainerName('')).toBe(`${terminalRunPrefix()}terminal`)
  })

  it('mounts only the active workspace roots: two roots, deduped names, primary cwd, no home or renderer cwd', () => {
    const parent = tempDir('pit-term-roots-')
    const alpha = path.join(parent, 'alpha'); fs.mkdirSync(alpha)
    const beta = path.join(parent, 'beta'); fs.mkdirSync(beta)
    const temp = tempDir('pit-term-tmp-')
    const alphaMount = `/workspace/${sandboxRootMountName('alpha', alpha)}`
    const betaMount = `/workspace/${sandboxRootMountName('beta', beta)}`
    const plan = buildTerminalShellPlan({
      setting: 'auto', termId: 'term-two',
      roots: [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }],
      tempDir: temp, network: false, env: SECRET_ENV, shellCwd: '/home/tester',
      detected: dockerDetected, probes: { dockerImage: () => true }, platform: 'linux',
    })
    expect(plan.command).toBe('docker')
    expect(plan.args).toEqual([
      'run', '-it', '--rm', '--pull', 'never', '--name', terminalContainerName('term-two'), '--init',
      '--network', 'none', '--user', '1000:1000', '--memory', '1g', '--cpus', '1',
      '-v', `${alpha}:${alphaMount}`, '-v', `${beta}:${betaMount}`, '-v', `${temp}:/tmp`,
      '-w', alphaMount, 'alpine:3.20', 'sh',
    ])
    expect(plan.args).not.toContain('--privileged')
    expect(plan.args.join(' ')).not.toContain('docker.sock')
    expect(plan.args.join(' ')).not.toContain('/home/tester')
    expect(plan.cwd).toBe(alpha)
    expect(plan.isolated).toBe(true)

    const sameAlpha = `/workspace/${sandboxRootMountName('same', alpha)}`
    const sameBeta = `/workspace/${sandboxRootMountName('same', beta)}`
    expect(sameAlpha).not.toBe(sameBeta)
    const dup = buildTerminalShellPlan({
      setting: 'auto', termId: 'term-dup',
      roots: [{ path: alpha, name: 'same' }, { path: beta, name: 'same' }],
      tempDir: temp, network: false, env: SECRET_ENV,
      detected: dockerDetected, probes: { dockerImage: () => true }, platform: 'linux',
    })
    expect(dup.args).toEqual(expect.arrayContaining(['-v', `${alpha}:${sameAlpha}`, '-v', `${beta}:${sameBeta}`, '-w', sameAlpha]))
    const dupReversed = buildTerminalShellPlan({
      setting: 'auto', termId: 'term-dup',
      roots: [{ path: beta, name: 'same' }, { path: alpha, name: 'same' }],
      primaryRootPath: beta,
      tempDir: temp, network: false, env: SECRET_ENV,
      detected: dockerDetected, probes: { dockerImage: () => true }, platform: 'linux',
    })
    expect(dupReversed.args).toEqual(expect.arrayContaining(['-v', `${alpha}:${sameAlpha}`, '-v', `${beta}:${sameBeta}`, '-w', sameBeta]))

    const twoRoots = [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }]
    const bwrap = buildTerminalShellPlan({ setting: 'auto', termId: 'term-bw', roots: twoRoots, tempDir: temp, network: false, env: SECRET_ENV, detected: bwrapDetected, platform: 'linux' })
    expect(bwrap.args).toEqual(expect.arrayContaining(['--bind', alpha, alphaMount, '--bind', beta, betaMount]))
    expect(bwrap.args[bwrap.args.indexOf('--chdir') + 1]).toBe(alphaMount)
    const wsl = buildTerminalShellPlan({ setting: 'auto', termId: 'term-wsl', roots: twoRoots, tempDir: temp, network: false, env: SECRET_ENV, detected: wslDetected, platform: 'win32' })
    expect(wsl.args).toEqual(expect.arrayContaining(['--bind', wslPathForTest(alpha), alphaMount, '--bind', wslPathForTest(beta), betaMount]))
    expect(wsl.args[wsl.args.indexOf('--chdir') + 1]).toBe(alphaMount)
    const mac = buildTerminalShellPlan({ setting: 'auto', termId: 'term-mac', roots: twoRoots, tempDir: temp, network: false, env: SECRET_ENV, detected: macDetected, platform: 'darwin' })
    expect(mac.args[1]).toContain(`(subpath ${JSON.stringify(fs.realpathSync(alpha))})`)
    expect(mac.args[1]).toContain(`(subpath ${JSON.stringify(fs.realpathSync(beta))})`)
    expect(mac.args[1]).not.toContain('/home/tester')
  })

  it('no workspace roots: legacy shell with the "no workspace folder is open" banner and no mounts', () => {
    const empty = buildTerminalShellPlan({ setting: 'auto', termId: 'term-none', roots: [], shellCwd: '/home/tester', env: SECRET_ENV, detected: dockerDetected, probes: { dockerImage: () => true }, platform: 'linux' })
    expect(empty.command).toBe('bash')
    expect(empty.args).toEqual([])
    expect(empty.isolated).toBe(false)
    expect(empty.banner).toBe('Not sandboxed: no workspace folder is open')
    expect(empty.cwd).toBe('/home/tester')

    // Defensive check: home and drive/filesystem roots are rejected even if passed.
    const home = buildTerminalShellPlan({ setting: 'auto', termId: 'term-home', roots: [os.homedir()], shellCwd: '/home/tester', env: SECRET_ENV, detected: dockerDetected, probes: { dockerImage: () => true }, platform: 'linux' })
    expect(home.isolated).toBe(false)
    expect(home.banner).toBe('Not sandboxed: no workspace folder is open')
    expect(home.args).toEqual([])
    const driveRoot = path.parse(process.cwd()).root
    const drive = buildTerminalShellPlan({ setting: 'auto', termId: 'term-drive', roots: [driveRoot], shellCwd: '/home/tester', env: SECRET_ENV, detected: dockerDetected, probes: { dockerImage: () => true }, platform: 'linux' })
    expect(drive.isolated).toBe(false)
    expect(drive.banner).toBe('Not sandboxed: no workspace folder is open')
  })

  it('explicit backends check their own availability and never swap silently', () => {
    const workspace = tempDir('pit-term-ws-')
    const temp = tempDir('pit-term-tmp-')
    const explicitDocker = buildTerminalShellPlan({
      setting: 'docker', termId: 'term-exp', workspace, tempDir: temp, network: false, env: SECRET_ENV,
      detected: wslDetected, probes: { docker: () => dockerDetected, dockerImage: () => true }, platform: 'win32',
    })
    expect(explicitDocker.backend).toBe('docker')
    expect(explicitDocker.command).toBe('docker')
    expect(explicitDocker.isolated).toBe(true)
    expect(explicitDocker.banner).toBeUndefined()

    const down = buildTerminalShellPlan({
      setting: 'docker', termId: 'term-down', workspace, tempDir: temp, network: false, env: SECRET_ENV,
      detected: dockerDetected, probes: { docker: () => ({ backend: 'docker', available: false, isolated: false, guarantee: 'down' }) }, platform: 'linux',
    })
    expect(down.command).toBe('bash')
    expect(down.args).toEqual([])
    expect(down.isolated).toBe(false)
    expect(down.backend).toBe('docker')
    expect(down.banner).toBe('Not sandboxed: requested backend docker is not available')
  })

  it('missing Docker image runs the legacy shell with the pull banner and never auto-pulls', () => {
    const workspace = tempDir('pit-term-ws-')
    const temp = tempDir('pit-term-tmp-')
    const plan = buildTerminalShellPlan({
      setting: 'auto', termId: 'term-img', workspace, tempDir: temp, network: false, env: SECRET_ENV,
      detected: dockerDetected, probes: { dockerImage: () => false }, platform: 'linux',
    })
    expect(plan.command).toBe('bash')
    expect(plan.args).toEqual([])
    expect(plan.isolated).toBe(false)
    expect(plan.backend).toBe('docker')
    expect(plan.containerName).toBeUndefined()
    expect(plan.banner).toBe('Not sandboxed: Docker image alpine:3.20 is not present (run: docker pull alpine:3.20)')
  })

  it('shows a banner and falls back to an existing root when the primary workspace root folder is missing', () => {
    const parent = tempDir('pit-term-missing-')
    const missing = path.join(parent, 'gone')
    const beta = path.join(parent, 'beta'); fs.mkdirSync(beta)
    const temp = tempDir('pit-term-tmp-')
    const roots = [{ path: missing, name: 'gone' }, { path: beta, name: 'beta' }]

    const off = buildTerminalShellPlan({ setting: 'off', termId: 'term-miss-1', roots, primaryRootPath: missing, shellCwd: missing, env: SECRET_ENV, platform: 'linux' })
    expect(off.command).toBe('bash')
    expect(off.args).toEqual([])
    expect(off.cwd).toBe(beta)
    expect(off.banner).toBe(`Workspace folder not found: ${missing}. The terminal opened in ${beta}.`)

    const docker = buildTerminalShellPlan({
      setting: 'auto', termId: 'term-miss-2', roots, primaryRootPath: missing, shellCwd: missing,
      tempDir: temp, network: false, env: SECRET_ENV, detected: dockerDetected, probes: { dockerImage: () => true }, platform: 'linux',
    })
    const betaMount = `/workspace/${sandboxRootMountName('beta', beta)}`
    expect(docker.isolated).toBe(true)
    expect(docker.cwd).toBe(beta)
    expect(docker.args).toEqual(expect.arrayContaining(['-v', `${beta}:${betaMount}`, '-w', betaMount]))
    expect(docker.args.join(' ')).not.toContain(missing)
    expect(docker.banner).toBe(`Workspace folder not found: ${missing}. The terminal opened in ${betaMount}.`)

    const onlyMissing = buildTerminalShellPlan({ setting: 'off', termId: 'term-miss-3', roots: [{ path: missing, name: 'gone' }], primaryRootPath: missing, shellCwd: missing, env: SECRET_ENV, platform: 'linux' })
    expect(onlyMissing.cwd).not.toBe(missing)
    expect(onlyMissing.banner).toBe(`Workspace folder not found: ${missing}. The terminal opened in ${onlyMissing.cwd}.`)
  })
})

describe('terminal:create/terminal:kill lifecycle (#96)', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    mocks.spawn.mockClear()
    mocks.spawnSync.mockReset()
    mocks.ptyInstances.length = 0
    mocks.settings = { terminalSandbox: 'off', terminalFilterEnv: false }
    resetTerminalSandboxDetectionCache()
    // Docker usable, no other backend: where.exe/which docker succeeds, docker probes succeed.
    mocks.spawnSync.mockImplementation((cmd: string, args: string[] = []) => {
      if ((cmd === 'where.exe' || cmd === 'which') && args[0] === 'docker') return { status: 0, stdout: 'docker\n' }
      if (cmd === 'docker' && args[0] === 'info') return { status: 0, stdout: '27.0\n' }
      if (cmd === 'docker' && args[0] === 'image' && args[1] === 'inspect') return { status: 0, stdout: '' }
      if (cmd === 'docker' && args[0] === 'ps') return { status: 0, stdout: '' }
      if (cmd === 'docker' && args[0] === 'rm') return { status: 0, stdout: '' }
      return { status: 1, stdout: '' }
    })
  })

  it('keeps the default spawn byte-for-byte unchanged when the setting is off', async () => {
    registerTerminalHandlers(() => [], () => ['C:\\work'])
    const create = mocks.handlers.get('terminal:create')!
    const result = await create(null, 'term-1', 'C:\\work')
    expect(result).toEqual({ success: true, sandbox: { requested: false, isolated: false, backend: 'none' } })
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? 'powershell.exe' : 'bash',
      [],
      { name: 'xterm-256color', cols: 120, rows: 30, cwd: 'C:\\work', env: process.env },
    )
    const callEnv = mocks.spawn.mock.calls[0][2].env
    expect(callEnv).toBe(process.env)
  })

  it('opens in another root and returns a missing-folder banner when the primary root folder is gone', async () => {
    const parent = tempDir('pit-term-missing-ipc-')
    const missing = path.join(parent, 'gone')
    const beta = path.join(parent, 'beta'); fs.mkdirSync(beta)
    registerTerminalHandlers(() => [], () => [{ path: missing, name: 'gone' }, { path: beta, name: 'beta' }], () => missing)
    const create = mocks.handlers.get('terminal:create')!
    const result = await create(null, 'term-miss', missing)
    expect(result.success).toBe(true)
    expect(result.sandbox).toEqual({ requested: false, isolated: false, backend: 'none', banner: `Workspace folder not found: ${missing}. The terminal opened in ${beta}.` })
    expect(mocks.spawn.mock.calls[0][2].cwd).toBe(beta)
  })

  it('still applies the env filter to the unsandboxed shell when that setting is on', async () => {
    mocks.settings = { terminalSandbox: 'off', terminalFilterEnv: true }
    registerTerminalHandlers(() => [], () => ['C:\\work'])
    const create = mocks.handlers.get('terminal:create')!
    await create(null, 'term-1', 'C:\\work')
    const callEnv = mocks.spawn.mock.calls[0][2].env
    expect(callEnv).not.toBe(process.env)
    expect(Object.keys(callEnv).some((key) => /(token|secret|password|api[_-]?key|credential)/i.test(key))).toBe(false)
  })

  it('auto with a detected isolated backend uses the sandbox argv, filters env, removes stale containers, and cleans up on kill and exit', async () => {
    const workspace = tempDir('pit-term-ws-')
    mocks.settings = { terminalSandbox: 'auto', terminalFilterEnv: false }
    registerTerminalHandlers(() => [], () => [workspace], () => workspace)
    const create = mocks.handlers.get('terminal:create')!
    const created = await create(null, 'term-1', workspace)
    expect(created.sandbox).toEqual({ requested: true, isolated: true, backend: 'docker' })
    expect(created.sandbox.banner).toBeUndefined()
    const [command, args, options] = mocks.spawn.mock.calls[0]
    expect(command).toBe('docker')
    expect(args).toContain('-it')
    expect(args).toContain('--rm')
    expect(args).toEqual(expect.arrayContaining(['-v', `${workspace}:/workspace/${sandboxRootMountName(path.basename(workspace), workspace)}`, '--name', terminalContainerName('term-1')]))
    expect(options.cwd).toBe(workspace)
    expect(options.env).not.toBe(process.env)
    // Stale container with the same name is removed before start, then docker run.
    const countRm = (name: string) => mocks.spawnSync.mock.calls.filter(([cmd, argv]) => cmd === 'docker' && argv?.[0] === 'rm' && argv.includes(name)).length
    const beforeKill = countRm(terminalContainerName('term-1'))
    expect(beforeKill).toBeGreaterThanOrEqual(1)

    // Kill via IPC removes the container.
    const kill = mocks.handlers.get('terminal:kill')!
    await kill(null, 'term-1')
    expect(countRm(terminalContainerName('term-1'))).toBe(beforeKill + 1)

    // Exit path removes the container too.
    const created2 = await create(null, 'term-2', workspace)
    expect(created2.sandbox.isolated).toBe(true)
    const instance = mocks.ptyInstances[mocks.ptyInstances.length - 1]
    instance.onExitCb?.({ exitCode: 0 })
    const rmTerm2 = mocks.spawnSync.mock.calls.filter(([cmd, argv]) => cmd === 'docker' && argv?.[0] === 'rm' && argv.includes(terminalContainerName('term-2')))
    expect(rmTerm2.length).toBeGreaterThan(0)
  })

  it('auto on an unisolated machine reports the real backend, shows the banner, and runs the normal shell', async () => {
    const workspace = tempDir('pit-term-ws-')
    mocks.spawnSync.mockImplementation(() => ({ status: 1, stdout: '' }))
    resetTerminalSandboxDetectionCache()
    mocks.settings = { terminalSandbox: 'auto', terminalFilterEnv: false }
    registerTerminalHandlers(() => [], () => [workspace], () => workspace)
    const create = mocks.handlers.get('terminal:create')!
    const result = await create(null, 'term-1', workspace)
    expect(result.success).toBe(true)
    expect(result.sandbox.requested).toBe(true)
    expect(result.sandbox.isolated).toBe(false)
    expect(result.sandbox.banner.startsWith('Not sandboxed: ')).toBe(true)
    expect(mocks.spawn.mock.calls[0][0]).toBe(process.platform === 'win32' ? 'powershell.exe' : 'bash')
    expect(mocks.spawn.mock.calls[0][1]).toEqual([])
    expect(mocks.spawn.mock.calls[0][2].cwd).toBe(workspace)
    const info = await mocks.handlers.get('terminalSandbox:info')!(null)
    expect(info.detected.backend).toBe(result.sandbox.backend)
    expect(info.setting).toBe('auto')
  })

  it('no workspace roots: legacy shell with banner; renderer cwd is never mounted', async () => {
    mocks.settings = { terminalSandbox: 'auto', terminalFilterEnv: false }
    registerTerminalHandlers(() => [], () => [], () => null)
    const create = mocks.handlers.get('terminal:create')!
    const result = await create(null, 'term-1', os.homedir())
    expect(result.success).toBe(true)
    expect(result.sandbox).toEqual({
      requested: true, isolated: false, backend: 'docker',
      banner: 'Not sandboxed: no workspace folder is open',
    })
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? 'powershell.exe' : 'bash', [],
      expect.objectContaining({ cwd: os.homedir() }),
    )
  })

  it('renderer cwd at HOME with workspace open: only the workspace root is mounted', async () => {
    const workspace = tempDir('pit-term-ws-')
    mocks.settings = { terminalSandbox: 'auto', terminalFilterEnv: false }
    registerTerminalHandlers(() => [], () => [{ path: workspace, name: 'repo' }], () => workspace)
    const create = mocks.handlers.get('terminal:create')!
    const result = await create(null, 'term-1', os.homedir())
    expect(result.sandbox.isolated).toBe(true)
    const [, args] = mocks.spawn.mock.calls[0]
    const repoMount = `/workspace/${sandboxRootMountName('repo', workspace)}`
    expect(args).toEqual(expect.arrayContaining(['-v', `${workspace}:${repoMount}`, '-w', repoMount]))
    const volumes = args.flatMap((value: string, index: number) => (index > 0 && args[index - 1] === '-v' ? [value] : []))
    expect(volumes).toHaveLength(2)
    expect(volumes[0]).toBe(`${workspace}:${repoMount}`)
    expect(volumes.some((volume: string) => volume.startsWith(`${os.homedir()}:`))).toBe(false)
    expect(args).not.toContain(os.homedir())
    expect(args.join(' ')).not.toContain('--privileged')
    expect(args.join(' ')).not.toContain('docker.sock')
  })

  it('missing Docker image: banner and legacy shell, no image pull', async () => {
    const workspace = tempDir('pit-term-ws-')
    mocks.spawnSync.mockImplementation((cmd: string, args: string[] = []) => {
      if ((cmd === 'where.exe' || cmd === 'which') && args[0] === 'docker') return { status: 0, stdout: 'docker\n' }
      if (cmd === 'docker' && args[0] === 'info') return { status: 0, stdout: '27.0\n' }
      if (cmd === 'docker' && args[0] === 'image' && args[1] === 'inspect') return { status: 1, stdout: '' }
      if (cmd === 'docker' && args[0] === 'ps') return { status: 0, stdout: '' }
      return { status: 1, stdout: '' }
    })
    resetTerminalSandboxDetectionCache()
    mocks.settings = { terminalSandbox: 'auto', terminalFilterEnv: false }
    registerTerminalHandlers(() => [], () => [workspace], () => workspace)
    const create = mocks.handlers.get('terminal:create')!
    const result = await create(null, 'term-1', workspace)
    expect(result.sandbox).toEqual({
      requested: true, isolated: false, backend: 'docker',
      banner: 'Not sandboxed: Docker image alpine:3.20 is not present (run: docker pull alpine:3.20)',
    })
    expect(mocks.spawn).toHaveBeenCalledWith(
      process.platform === 'win32' ? 'powershell.exe' : 'bash', [],
      expect.objectContaining({ cwd: workspace }),
    )
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && Array.isArray(argv) && argv.includes('pull'))).toBe(false)
  })
})

describe('terminalSandbox:info image presence (#96)', () => {
  const mockDockerImage = (present: boolean) => {
    mocks.spawnSync.mockImplementation((cmd: string, args: string[] = []) => {
      if ((cmd === 'where.exe' || cmd === 'which') && args[0] === 'docker') return { status: 0, stdout: 'docker\n' }
      if (cmd === 'docker' && args[0] === 'info') return { status: 0, stdout: '27\n' }
      if (cmd === 'docker' && args[0] === 'image' && args[1] === 'inspect') return { status: present ? 0 : 1, stdout: '' }
      return { status: 1, stdout: '' }
    })
  }

  beforeEach(() => {
    mocks.handlers.clear()
    mocks.spawnSync.mockReset()
    mocks.childSpawn.mockReset()
    mocks.approval = { action: 'approve' }
    mocks.settings = { terminalSandbox: 'off', terminalFilterEnv: false }
    resetTerminalSandboxDetectionCache()
  })

  it('reports whether the Docker sandbox image is present', async () => {
    mockDockerImage(true)
    registerTerminalHandlers(() => [])
    const info = await mocks.handlers.get('terminalSandbox:info')!(null)
    expect(info.image).toEqual({ name: 'alpine:3.20', present: true })
    expect(mocks.spawnSync.mock.calls.some(([cmd, args]) => cmd === 'docker' && args?.join(' ') === 'image inspect alpine:3.20')).toBe(true)

    resetTerminalSandboxDetectionCache()
    mockDockerImage(false)
    const missing = await mocks.handlers.get('terminalSandbox:info')!(null)
    expect(missing.image).toEqual({ name: 'alpine:3.20', present: false })
  })

  it('refreshes image presence after a successful sandbox image preparation', async () => {
    mockDockerImage(false)
    registerTerminalHandlers(() => [])
    const before = await mocks.handlers.get('terminalSandbox:info')!(null)
    expect(before.image.present).toBe(false)

    const child = fakeDockerChild()
    mocks.childSpawn.mockReturnValue(child)
    const pending = mocks.handlers.get('terminalSandbox:prepareImage')!({ sender: {} })
    await vi.waitFor(() => expect(mocks.childSpawn).toHaveBeenCalledTimes(1))
    mockDockerImage(true)
    child.emit('close', 0)
    await expect(pending).resolves.toEqual({ success: true })

    const after = await mocks.handlers.get('terminalSandbox:info')!(null)
    expect(after.image).toEqual({ name: 'alpine:3.20', present: true })
  })
})

describe('terminalSandbox:prepareImage handler (#96)', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    mocks.childSpawn.mockReset()
    mocks.approval = { action: 'approve' }
    mocks.spawnSync.mockReset()
  })

  it('runs docker pull after approval and reports success', async () => {
    registerTerminalHandlers(() => [])
    const child = fakeDockerChild()
    mocks.childSpawn.mockReturnValue(child)
    const prepare = mocks.handlers.get('terminalSandbox:prepareImage')!
    const pending = prepare({ sender: {} })
    await vi.waitFor(() => expect(mocks.childSpawn).toHaveBeenCalledTimes(1))
    expect(mocks.childSpawn).toHaveBeenCalledWith('docker', ['pull', 'alpine:3.20'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    child.emit('close', 0)
    await expect(pending).resolves.toEqual({ success: true })
  })

  it('cancels without spawning docker when approval is rejected', async () => {
    mocks.approval = { action: 'reject' }
    registerTerminalHandlers(() => [])
    const prepare = mocks.handlers.get('terminalSandbox:prepareImage')!
    await expect(prepare({ sender: {} })).resolves.toEqual({ success: false, error: 'Preparation cancelled.' })
    expect(mocks.childSpawn).not.toHaveBeenCalled()
  })

  it('reports a spawn error and a non-zero exit with stderr', async () => {
    registerTerminalHandlers(() => [])
    const prepare = mocks.handlers.get('terminalSandbox:prepareImage')!
    const errored = fakeDockerChild()
    mocks.childSpawn.mockReturnValueOnce(errored)
    const first = prepare({ sender: {} })
    await vi.waitFor(() => expect(mocks.childSpawn).toHaveBeenCalledTimes(1))
    errored.emit('error', new Error('docker not found'))
    await expect(first).resolves.toEqual({ success: false, error: 'docker not found' })

    const failed = fakeDockerChild()
    mocks.childSpawn.mockReturnValueOnce(failed)
    const second = prepare({ sender: {} })
    await vi.waitFor(() => expect(mocks.childSpawn).toHaveBeenCalledTimes(2))
    failed.stderr.emit('data', 'pull access denied\n')
    failed.emit('close', 1)
    await expect(second).resolves.toEqual({ success: false, error: 'pull access denied\n' })
  })

  it('times out a slow docker pull, kills the child, and ignores a late close', async () => {
    const child = fakeDockerChild()
    mocks.childSpawn.mockReturnValue(child)
    expect(SANDBOX_IMAGE_PREPARE_TIMEOUT_MS).toBeGreaterThan(30_000)
    const pending = prepareSandboxImage(40)
    await expect(pending).resolves.toEqual({ success: false, error: 'Docker image preparation timed out after 1s.' })
    expect(child.kill).toHaveBeenCalledTimes(1)
    child.emit('close', 0)
  })
})

describe('terminal workspace notices (#96)', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    mocks.spawn.mockClear()
    mocks.spawnSync.mockReset()
    mocks.spawnSync.mockImplementation(() => ({ status: 1, stdout: '' }))
    mocks.ptyInstances.length = 0
    mocks.settings = { terminalSandbox: 'off', terminalFilterEnv: false }
  })

  it('notifies a running terminal when its root is removed and the primary root changes', async () => {
    const parent = tempDir('pit-term-notice-')
    const alpha = path.join(parent, 'alpha'); fs.mkdirSync(alpha)
    const beta = path.join(parent, 'beta'); fs.mkdirSync(beta)
    let roots = [{ path: alpha, name: 'Alpha Project' }, { path: beta, name: 'Beta Project' }]
    let primary = alpha
    const sent: Array<unknown[]> = []
    const win = { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => sent.push(args) } }
    const terminalApi = registerTerminalHandlers(() => [win as any], () => roots, () => primary)
    const create = mocks.handlers.get('terminal:create')!
    await create(null, 'term-chg', alpha)
    sent.length = 0

    // The primary root is removed and beta becomes the primary root.
    roots = [{ path: beta, name: 'Beta Project' }]
    primary = beta
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([['terminal:notice', 'term-chg', 'Workspace folder removed: Alpha Project. Primary workspace folder changed to Beta Project. This terminal is still in Alpha Project. Open a new terminal to use the current workspace.']])
    sent.length = 0
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([])
  })

  it('notifies a running terminal when the primary root changes and when its root is later removed', async () => {
    const parent = tempDir('pit-term-notice-primary-')
    const alpha = path.join(parent, 'alpha'); fs.mkdirSync(alpha)
    const beta = path.join(parent, 'beta'); fs.mkdirSync(beta)
    let roots = [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }]
    let primary = alpha
    const sent: Array<unknown[]> = []
    const win = { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => sent.push(args) } }
    const terminalApi = registerTerminalHandlers(() => [win as any], () => roots, () => primary)
    const create = mocks.handlers.get('terminal:create')!
    await create(null, 'term-pri', alpha)
    sent.length = 0

    primary = beta
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([['terminal:notice', 'term-pri', 'Primary workspace folder changed to beta. This terminal is still in alpha. Open a new terminal to use the current workspace.']])
    sent.length = 0
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([])

    // alpha is still the shell's root even after the primary root changed; removing it is reported as alpha.
    roots = [{ path: beta, name: 'beta' }]
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([['terminal:notice', 'term-pri', 'Workspace folder removed: alpha. Primary workspace folder changed to beta. This terminal is still in alpha. Open a new terminal to use the current workspace.']])
    sent.length = 0
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([])
  })

  it('refreshes and clears the notice when the removed root returns and the primary changes back', async () => {
    const parent = tempDir('pit-term-notice-recover-')
    const alpha = path.join(parent, 'alpha'); fs.mkdirSync(alpha)
    const beta = path.join(parent, 'beta'); fs.mkdirSync(beta)
    let roots = [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }]
    let primary = alpha
    const sent: Array<unknown[]> = []
    const win = { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => sent.push(args) } }
    const terminalApi = registerTerminalHandlers(() => [win as any], () => roots, () => primary)
    const create = mocks.handlers.get('terminal:create')!
    await create(null, 'term-recover', alpha)
    sent.length = 0

    roots = [{ path: beta, name: 'beta' }]
    primary = beta
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([['terminal:notice', 'term-recover', 'Workspace folder removed: alpha. Primary workspace folder changed to beta. This terminal is still in alpha. Open a new terminal to use the current workspace.']])
    sent.length = 0

    // alpha returns while beta is still primary: refresh the banner to keep only the primary warning.
    roots = [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }]
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([['terminal:notice', 'term-recover', 'Primary workspace folder changed to beta. This terminal is still in alpha. Open a new terminal to use the current workspace.']])
    sent.length = 0

    // primary changes back to alpha: clear the stale banner.
    primary = alpha
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([['terminal:notice', 'term-recover', '']])
    sent.length = 0
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([])
  })

  it('clears the primary warning for a terminal opened in a subfolder when the primary changes back', async () => {
    const parent = tempDir('pit-term-notice-subfolder-')
    const alpha = path.join(parent, 'alpha'); fs.mkdirSync(alpha)
    const nested = path.join(alpha, 'nested'); fs.mkdirSync(nested)
    const beta = path.join(parent, 'beta'); fs.mkdirSync(beta)
    const roots = [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }]
    let primary = alpha
    const sent: Array<unknown[]> = []
    const win = { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => sent.push(args) } }
    const terminalApi = registerTerminalHandlers(() => [win as any], () => roots, () => primary)
    const create = mocks.handlers.get('terminal:create')!
    await create(null, 'term-sub', nested)
    sent.length = 0

    primary = beta
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([['terminal:notice', 'term-sub', 'Primary workspace folder changed to beta. This terminal is still in alpha. Open a new terminal to use the current workspace.']])
    sent.length = 0

    primary = alpha
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([['terminal:notice', 'term-sub', '']])
    sent.length = 0
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([])
  })

  it('does not send a removed notice when the shell opened outside all workspace roots', async () => {
    const parent = tempDir('pit-term-notice-outside-')
    const missing = path.join(parent, 'gone')
    const roots = [{ path: missing, name: 'gone' }]
    const sent: Array<unknown[]> = []
    const win = { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => sent.push(args) } }
    const terminalApi = registerTerminalHandlers(() => [win as any], () => roots, () => missing)
    const create = mocks.handlers.get('terminal:create')!
    await create(null, 'term-outside', missing)
    sent.length = 0
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([])
  })

  it('shows workspace root names in notices for a Docker terminal', async () => {
    const parent = tempDir('pit-term-notice-docker-')
    const alpha = path.join(parent, 'alpha'); fs.mkdirSync(alpha)
    const beta = path.join(parent, 'beta'); fs.mkdirSync(beta)
    mocks.spawnSync.mockReset()
    mocks.spawnSync.mockImplementation((cmd: string, args: string[] = []) => {
      if ((cmd === 'where.exe' || cmd === 'which') && args[0] === 'docker') return { status: 0, stdout: 'docker\n' }
      if (cmd === 'docker' && args[0] === 'info') return { status: 0, stdout: '27.0\n' }
      if (cmd === 'docker' && args[0] === 'image' && args[1] === 'inspect') return { status: 0, stdout: '' }
      if (cmd === 'docker' && args[0] === 'ps') return { status: 0, stdout: '' }
      if (cmd === 'docker' && args[0] === 'rm') return { status: 0, stdout: '' }
      return { status: 1, stdout: '' }
    })
    mocks.settings = { terminalSandbox: 'auto', terminalFilterEnv: false }
    let roots = [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }]
    let primary = alpha
    const sent: Array<unknown[]> = []
    const win = { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => sent.push(args) } }
    const terminalApi = registerTerminalHandlers(() => [win as any], () => roots, () => primary)
    const create = mocks.handlers.get('terminal:create')!
    const created = await create(null, 'term-docker', alpha)
    expect(created.sandbox).toEqual({ requested: true, isolated: true, backend: 'docker' })
    sent.length = 0

    primary = beta
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([['terminal:notice', 'term-docker', 'Primary workspace folder changed to beta. This terminal is still in alpha. Open a new terminal to use the current workspace.']])
    sent.length = 0

    roots = [{ path: beta, name: 'beta' }]
    terminalApi.notifyWorkspaceChanged()
    expect(sent).toEqual([['terminal:notice', 'term-docker', 'Workspace folder removed: alpha. Primary workspace folder changed to beta. This terminal is still in alpha. Open a new terminal to use the current workspace.']])
  })
})

describe('terminal sandbox container cleanup helpers (#96)', () => {
  it('removes only containers of this app run and ignores other names', () => {
    mocks.spawnSync.mockReset()
    mocks.spawnSync.mockImplementation((cmd: string, args: string[] = []) => {
      if ((cmd === 'where.exe' || cmd === 'which') && args[0] === 'docker') return { status: 0, stdout: 'docker\n' }
      if (cmd === 'docker' && args[0] === 'ps') return { status: 0, stdout: 'abc123\ndef456\n' }
      return { status: 0, stdout: '' }
    })
    removeTerminalContainer('pit-sbx-other')
    removeTerminalContainer('pit-term-term-9')
    removeTerminalContainer('pit-term-424242-bbbb2222-term-9')
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && argv?.[0] === 'rm')).toBe(false)
    const own = terminalContainerName('term-9')
    removeTerminalContainer(own)
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && JSON.stringify(argv) === JSON.stringify(['rm', '-f', own]))).toBe(true)
    cleanupTerminalSandboxContainers()
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && argv?.[0] === 'ps' && argv.includes(`name=^${terminalRunPrefix()}`))).toBe(true)
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && JSON.stringify(argv) === JSON.stringify(['rm', '-f', 'abc123', 'def456']))).toBe(true)
  })

  it('removes stale containers only when the owning app process is gone', () => {
    mocks.spawnSync.mockReset()
    const livePid = process.pid
    const deadPid = livePid + 100000
    const liveName = `pit-term-${livePid}-aaaa1111-term-1`
    const deadName = `pit-term-${deadPid}-bbbb2222-term-1`
    mocks.spawnSync.mockImplementation((cmd: string, args: string[] = []) => {
      if ((cmd === 'where.exe' || cmd === 'which') && args[0] === 'docker') return { status: 0, stdout: 'docker\n' }
      if (cmd === 'docker' && args[0] === 'ps') return { status: 0, stdout: `id-live ${liveName}\nid-dead ${deadName}\nid-old pit-term-term-old\n` }
      return { status: 0, stdout: '' }
    })
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid: number) => {
      if (pid === livePid) return true
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
    })
    try {
      cleanupStaleTerminalSandboxContainers()
    } finally {
      killSpy.mockRestore()
    }
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && argv?.[0] === 'ps' && argv.includes('name=^pit-term-') && argv.includes('--format'))).toBe(true)
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && JSON.stringify(argv) === JSON.stringify(['rm', '-f', 'id-dead']))).toBe(true)
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && argv?.includes('id-live'))).toBe(false)
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && argv?.includes('id-old'))).toBe(false)
  })
})
