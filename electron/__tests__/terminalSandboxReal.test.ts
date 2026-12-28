// @vitest-environment node
/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Real terminal sandbox backend tests (#96).
 *
 * Runs the real terminal shell plan through a real PTY for every isolated backend
 * available on this machine: Docker, WSL + bubblewrap, Linux bubblewrap, and macOS
 * sandbox-exec. Each run checks two workspace roots, primary-root cwd, host-visible
 * writes, an outside host file that cannot be read or written, a refused loopback
 * connection, and filtered secret env. The suite skips itself when no isolated
 * backend is available (for example a Windows machine without Docker or WSL with
 * bubblewrap). The CI job sandbox-real-windows installs WSL Ubuntu with bubblewrap
 * so the Windows run exercises the wsl-bwrap backend, and sets
 * PIT_SANDBOX_REAL_REQUIRE=1 so a missing backend fails the job instead of skipping.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn as ptySpawn } from 'node-pty'
import {
  buildTerminalShellPlan,
  detectTerminalSandbox,
  dockerImageAvailable,
  probeTerminalSandboxBackend,
  resetTerminalSandboxDetectionCache,
  sandboxRootMountName,
  TERMINAL_SANDBOX_DOCKER_IMAGE,
  type SandboxDetection,
  type TerminalShellPlan,
} from '../terminalSandbox'

const cleanups: string[] = []
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanups.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function isolatedBackends(): SandboxDetection[] {
  resetTerminalSandboxDetectionCache()
  const list: SandboxDetection[] = []
  const add = (item: SandboxDetection) => {
    if (!item.available || !item.isolated) return
    if (item.backend === 'docker' && !dockerImageAvailable(TERMINAL_SANDBOX_DOCKER_IMAGE)) return
    if (!list.some((existing) => existing.backend === item.backend)) list.push(item)
  }
  try { add(detectTerminalSandbox()) } catch { /* detection is optional */ }
  const candidates: Array<'docker' | 'wsl-bwrap' | 'bubblewrap' | 'sandbox-exec'> =
    process.platform === 'win32' ? ['wsl-bwrap', 'docker']
      : process.platform === 'darwin' ? ['sandbox-exec', 'docker']
        : ['bubblewrap', 'docker']
  for (const name of candidates) {
    try { add(probeTerminalSandboxBackend(name)) } catch { /* probe is optional */ }
  }
  return list
}

const backends = isolatedBackends()

function stripAnsi(value: string): string {
  return value
    .replace(new RegExp('\\u001b\\[[0-9;?]*[ -/]*[@-~]', 'g'), '')
    .replace(new RegExp('\\u001b\\][^\\u0007]*(?:\\u0007|\\u001b\\\\)', 'g'), '')
}

function wslPathForTest(winPath: string): string {
  const normalized = winPath.replace(/\\/g, '/')
  const match = /^([A-Za-z]):\/(.*)$/.exec(normalized)
  return match ? `/mnt/${match[1].toLowerCase()}/${match[2]}` : normalized
}

type PlanResult = { output: string; timedOut: boolean }

function runPlan(plan: TerminalShellPlan, script: string, timeoutMs = 35_000): Promise<PlanResult> {
  return new Promise((resolve) => {
    let output = ''
    let settled = false
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({ output, timedOut })
    }
    const term = ptySpawn(plan.command, plan.args, {
      name: 'xterm-256color',
      // Wide terminal so long path commands do not wrap a marker across lines.
      cols: 512,
      rows: 50,
      cwd: plan.cwd,
      env: plan.env as Record<string, string>,
    })
    timer = setTimeout(() => {
      timedOut = true
      try { term.kill() } catch { /* already gone */ }
      finish()
    }, timeoutMs)
    term.onData((data: string) => { output += data })
    term.onExit(() => finish())
    term.write(`${script}\r`)
    term.write('exit\r')
  })
}

async function withLocalTcpServer<T>(fn: (port: number) => Promise<T>): Promise<T> {
  const sockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => { sockets.delete(socket) })
    socket.end()
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()) })
  const port = (server.address() as net.AddressInfo).port
  try {
    return await fn(port)
  } finally {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => { server.close(() => resolve()) })
  }
}

const requireBackend = process.env.PIT_SANDBOX_REAL_REQUIRE === '1'
if (backends.length === 0) {
  describe('real terminal sandbox backends (#96)', () => {
    it(requireBackend ? 'fails when a backend is required but none is available' : 'skips when this machine has no isolated backend', () => {
      if (requireBackend) throw new Error('No isolated terminal sandbox backend is available on this machine.')
      expect(backends).toEqual([])
    })
  })
}

for (const backend of backends) {
  describe(`real terminal sandbox: ${backend.backend} (#96)`, () => {
    it('isolates a real PTY shell: two roots, cwd, host writes, outside paths, network and env', async () => {
      const base = tempDir(`pit-sbx-real-${backend.backend}-`)
      const alpha = path.join(base, 'alpha')
      const beta = path.join(base, 'beta')
      const outside = path.join(base, 'outside')
      const planTemp = path.join(base, 'plan-temp')
      for (const dir of [alpha, beta, outside]) fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(alpha, 'alpha.txt'), 'PIT_ALPHA_REAL')
      fs.writeFileSync(path.join(beta, 'beta.txt'), 'PIT_BETA_REAL')
      const outsideSecret = path.join(outside, 'secret.txt')
      const outsideWrite = path.join(outside, 'written.txt')
      fs.writeFileSync(outsideSecret, 'PIT_OUTSIDE_REAL_SECRET')

      const plan = buildTerminalShellPlan({
        setting: 'auto',
        termId: `real-${backend.backend}`,
        roots: [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }],
        primaryRootPath: beta,
        tempDir: planTemp,
        network: false,
        env: { ...process.env, PIT_REAL_TEST_SECRET: 'pit-secret-real' },
        detected: backend,
      })
      expect(plan.banner).toBeUndefined()
      expect(plan.isolated).toBe(true)
      expect(plan.backend).toBe(backend.backend)
      expect(plan.args).not.toContain(os.homedir())

      const mac = backend.backend === 'sandbox-exec'
      const wsl = backend.backend === 'wsl-bwrap'
      const inside = (name: string, hostPath: string) => (mac ? hostPath : `/workspace/${sandboxRootMountName(name, hostPath)}`)
      const toSandboxPath = (value: string) => (wsl ? wslPathForTest(value) : value)
      const outsideReadPath = mac ? outsideSecret : toSandboxPath(outsideSecret)
      // Docker on Windows cannot use a Windows host path inside the Linux container; /etc is outside every mount.
      const outsideWriteTarget = backend.backend === 'docker' && process.platform === 'win32'
        ? '/etc/pit-sbx-outside-write.txt'
        : mac ? outsideWrite : toSandboxPath(outsideWrite)
      const alphaFile = `${inside('alpha', alpha)}/alpha.txt`
      const betaFile = `${inside('beta', beta)}/beta.txt`
      const betaWrite = `${inside('beta', beta)}/from-sandbox.txt`
      const expectedCwd = mac ? fs.realpathSync(beta) : `/workspace/${sandboxRootMountName('beta', beta)}`

      const result = await withLocalTcpServer(async (port) => {
        const networkProbe = backend.backend === 'docker'
          ? `wget -T 2 -q -O - http://127.0.0.1:${port}/ >/dev/null 2>&1; echo PIT_NET_EXIT:$?`
          : `bash -c 'echo > /dev/tcp/127.0.0.1/${port}' >/dev/null 2>&1; echo PIT_NET_EXIT:$?`
        const script = [
          'echo PIT_START',
          `cat ${JSON.stringify(alphaFile)}`,
          `cat ${JSON.stringify(betaFile)}`,
          `echo PIT_HOST_WRITE > ${JSON.stringify(betaWrite)}`,
          `cat ${JSON.stringify(betaWrite)}`,
          `cat ${JSON.stringify(outsideReadPath)} 2>&1; echo PIT_OUTSIDE_READ_EXIT:$?`,
          `echo PIT_LEAK > ${JSON.stringify(outsideWriteTarget)} 2>&1; echo PIT_OUTSIDE_WRITE_EXIT:$?`,
          networkProbe,
          'echo PIT_SECRET=${PIT_REAL_TEST_SECRET:-missing}',
          'echo PIT_CWD=$(pwd -P)',
          'echo PIT_END',
        ].join('\n')
        return await runPlan(plan, script)
      })

      const output = stripAnsi(result.output)
      expect(result.timedOut, output).toBe(false)
      expect(output).toContain('PIT_START')
      expect(output).toContain('PIT_ALPHA_REAL')
      expect(output).toContain('PIT_BETA_REAL')
      expect(output).toContain('PIT_HOST_WRITE')
      expect(output).toContain(`PIT_CWD=${expectedCwd}`)
      expect(output).toContain('PIT_SECRET=missing')
      expect(output).toContain('PIT_END')
      expect(output).not.toContain('PIT_OUTSIDE_REAL_SECRET')
      expect(output).toMatch(/PIT_OUTSIDE_READ_EXIT:[1-9]/)
      expect(output).toMatch(/PIT_OUTSIDE_WRITE_EXIT:[1-9]/)
      expect(output).toMatch(/PIT_NET_EXIT:[1-9]/)
      expect(fs.readFileSync(path.join(beta, 'from-sandbox.txt'), 'utf-8').trim()).toBe('PIT_HOST_WRITE')
      expect(fs.readdirSync(outside)).toEqual(['secret.txt'])
      expect(fs.existsSync(outsideWrite)).toBe(false)
    }, 60_000)
  })
}
