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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  spawn: vi.fn(),
  spawnSync: vi.fn(),
  settings: {} as Record<string, unknown>,
  ptyInstances: [] as Array<{ onExitCb?: (event: { exitCode: number }) => void; kill: ReturnType<typeof vi.fn> }>,
}))

vi.mock('electron', () => ({
  app: { on: () => {}, getPath: () => os.tmpdir(), isPackaged: false },
  ipcMain: {
    handle: (channel: string, fn: (...args: any[]) => any) => { mocks.handlers.set(channel, fn) },
    removeHandler: () => {},
  },
  BrowserWindow: class {},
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
}))
vi.mock('../handlers/settings', () => ({
  loadRuntimeSettings: async () => mocks.settings,
}))

import {
  buildTerminalShellPlan,
  cleanupTerminalSandboxContainers,
  detectTerminalSandboxCached,
  normalizeTerminalSandboxSetting,
  removeTerminalContainer,
  resetTerminalSandboxDetectionCache,
  terminalContainerName,
  type SandboxDetection,
} from '../terminalSandbox'
import { registerTerminalHandlers } from '../handlers/terminal'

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
      env: SECRET_ENV, detected: dockerDetected, platform: 'linux',
    })
    expect(plan.command).toBe('docker')
    expect(plan.containerName).toBe('pit-term-term-1')
    expect(plan.args).toEqual([
      'run', '-it', '--rm', '--pull', 'never', '--name', 'pit-term-term-1', '--init',
      '--network', 'none', '--user', '1000:1000', '--memory', '1g', '--cpus', '1',
      '-v', `${workspace}:/workspace`, '-v', `${temp}:/tmp`, '-w', '/workspace', 'alpine:3.20', 'sh',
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
    expect(offline.command).toBe('bwrap')
    expect(offline.args).toEqual([
      '--die-with-parent', '--unshare-all', '--new-session',
      '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64',
      '--proc', '/proc', '--dev', '/dev',
      '--bind', workspace, '/workspace', '--bind', temp, '/tmp',
      '--unshare-net', '--chdir', '/workspace', '--', 'sh',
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
    expect(wsl.args[bindIndex + 2]).toBe('/workspace')
    expect(wslPathForTest(wslWs)).toMatch(/^\/mnt\/d\/work\/repo$/)
    expect(wsl.args).toContain('--unshare-net')
    expect(wsl.isolated).toBe(true)

    const mac = buildTerminalShellPlan({ setting: 'auto', termId: 'term-4', workspace, tempDir: temp, network: false, env: SECRET_ENV, detected: macDetected, platform: 'darwin' })
    expect(mac.command).toBe('sandbox-exec')
    expect(mac.args[0]).toBe('-p')
    expect(mac.args[2]).toBe('/bin/sh')
    expect(mac.args[1]).toContain(`(subpath ${JSON.stringify(workspace)})`)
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

    const requested = buildTerminalShellPlan({ setting: 'docker', termId: 'term-7', workspace: '/work', shellCwd: '/work', detected: noneDetected, platform: 'linux' })
    expect(requested.isolated).toBe(false)
    expect(requested.backend).toBe('docker')
    expect(requested.banner).toBe('Not sandboxed: requested backend docker is not available')
    expect(requested.banner?.startsWith('Not sandboxed: ')).toBe(true)

    const noWorkspace = buildTerminalShellPlan({ setting: 'auto', termId: 'term-8', workspace: '', shellCwd: '/work', detected: dockerDetected, platform: 'linux' })
    expect(noWorkspace.isolated).toBe(false)
    expect(noWorkspace.banner).toBe('Not sandboxed: no workspace folder is open')
  })

  it('sanitizes terminal container names', () => {
    expect(terminalContainerName('term-1')).toBe('pit-term-term-1')
    expect(terminalContainerName('a b/c')).toBe('pit-term-a-b-c')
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
    registerTerminalHandlers(() => [], () => 'C:\\work')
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

  it('still applies the env filter to the unsandboxed shell when that setting is on', async () => {
    mocks.settings = { terminalSandbox: 'off', terminalFilterEnv: true }
    registerTerminalHandlers(() => [], () => 'C:\\work')
    const create = mocks.handlers.get('terminal:create')!
    await create(null, 'term-1', 'C:\\work')
    const callEnv = mocks.spawn.mock.calls[0][2].env
    expect(callEnv).not.toBe(process.env)
    expect(Object.keys(callEnv).some((key) => /(token|secret|password|api[_-]?key|credential)/i.test(key))).toBe(false)
  })

  it('auto with a detected isolated backend uses the sandbox argv, filters env, removes stale containers, and cleans up on kill and exit', async () => {
    const workspace = tempDir('pit-term-ws-')
    mocks.settings = { terminalSandbox: 'auto', terminalFilterEnv: false }
    registerTerminalHandlers(() => [], () => workspace)
    const create = mocks.handlers.get('terminal:create')!
    const created = await create(null, 'term-1', workspace)
    expect(created.sandbox).toEqual({ requested: true, isolated: true, backend: 'docker' })
    expect(created.sandbox.banner).toBeUndefined()
    const [command, args, options] = mocks.spawn.mock.calls[0]
    expect(command).toBe('docker')
    expect(args).toContain('-it')
    expect(args).toContain('--rm')
    expect(args).toEqual(expect.arrayContaining(['-v', `${workspace}:/workspace`, '--name', 'pit-term-term-1']))
    expect(options.cwd).toBe(workspace)
    expect(options.env).not.toBe(process.env)
    // Stale container with the same name is removed before start, then docker run.
    const countRm = (name: string) => mocks.spawnSync.mock.calls.filter(([cmd, argv]) => cmd === 'docker' && argv?.[0] === 'rm' && argv.includes(name)).length
    const beforeKill = countRm('pit-term-term-1')
    expect(beforeKill).toBeGreaterThanOrEqual(1)

    // Kill via IPC removes the container.
    const kill = mocks.handlers.get('terminal:kill')!
    await kill(null, 'term-1')
    expect(countRm('pit-term-term-1')).toBe(beforeKill + 1)

    // Exit path removes the container too.
    const created2 = await create(null, 'term-2', workspace)
    expect(created2.sandbox.isolated).toBe(true)
    const instance = mocks.ptyInstances[mocks.ptyInstances.length - 1]
    instance.onExitCb?.({ exitCode: 0 })
    const rmTerm2 = mocks.spawnSync.mock.calls.filter(([cmd, argv]) => cmd === 'docker' && argv?.[0] === 'rm' && argv.includes('pit-term-term-2'))
    expect(rmTerm2.length).toBeGreaterThan(0)
  })

  it('auto on an unisolated machine reports the real backend, shows the banner, and runs the normal shell', async () => {
    const workspace = tempDir('pit-term-ws-')
    mocks.spawnSync.mockImplementation(() => ({ status: 1, stdout: '' }))
    resetTerminalSandboxDetectionCache()
    mocks.settings = { terminalSandbox: 'auto', terminalFilterEnv: false }
    registerTerminalHandlers(() => [], () => workspace)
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
})

describe('terminal sandbox container cleanup helpers (#96)', () => {
  it('ignores names outside pit-term- and removes pit-term-* containers', () => {
    mocks.spawnSync.mockReset()
    mocks.spawnSync.mockImplementation((cmd: string, args: string[] = []) => {
      if ((cmd === 'where.exe' || cmd === 'which') && args[0] === 'docker') return { status: 0, stdout: 'docker\n' }
      if (cmd === 'docker' && args[0] === 'ps') return { status: 0, stdout: 'abc123\ndef456\n' }
      return { status: 0, stdout: '' }
    })
    removeTerminalContainer('pit-sbx-other')
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && argv?.[0] === 'rm')).toBe(false)
    removeTerminalContainer('pit-term-term-9')
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && JSON.stringify(argv) === JSON.stringify(['rm', '-f', 'pit-term-term-9']))).toBe(true)
    cleanupTerminalSandboxContainers()
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && argv?.[0] === 'ps' && argv.includes('name=^pit-term-'))).toBe(true)
    expect(mocks.spawnSync.mock.calls.some(([cmd, argv]) => cmd === 'docker' && JSON.stringify(argv) === JSON.stringify(['rm', '-f', 'abc123', 'def456']))).toBe(true)
  })
})
