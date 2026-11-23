import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { blockedNetworkCommand, detectTerminalSandbox, dockerImageAvailable, filterTerminalEnv, pathIsInsideRoot, prepareSandbox, redirectTargetsOutsideWorkspace, type SandboxDetection } from '../terminalSandbox'

describe('terminal sandbox policy', () => {
  const dockerOnPath = (() => { try { execFileSync('docker', ['version', '--format', '{{.ServerVersion}}'], { stdio: 'ignore' }); return true } catch { return false } })()
  const alpinePulled = dockerOnPath && (() => { try { execFileSync('docker', ['image', 'inspect', 'alpine:3.20'], { stdio: 'ignore' }); return true } catch { return false } })()
  it('detects Windows Job Object as resource-only, never isolation', () => {
    const result = detectTerminalSandbox('win32')
    expect(['docker', 'wsl-bwrap', 'windows-job-object']).toContain(result.backend)
    if (result.backend === 'windows-job-object') { expect(result.isolated).toBe(false); expect(result.guarantee).toMatch(/resource-limits fallback label only/i) }
  })

  it('filters credential-like environment variables', () => {
    const filtered = filterTerminalEnv({ PATH: 'x', OPENAI_API_KEY: 'secret', SESSION_TOKEN: 'secret', SAFE_VALUE: 'ok' })
    expect(filtered).toEqual({ PATH: 'x', SAFE_VALUE: 'ok' })
  })

  it('keeps PATH HOME and USERPROFILE while removing matching secrets', () => {
    const filtered = filterTerminalEnv({
      PATH: '/usr/bin',
      HOME: '/home/virender',
      USERPROFILE: 'C:\\Users\\virender',
      OPENAI_API_KEY: 'secret',
      GH_TOKEN: 'secret',
      DB_PASSWORD: 'secret',
      SAFE_VALUE: 'ok',
    })
    expect(filtered).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/virender',
      USERPROFILE: 'C:\\Users\\virender',
      SAFE_VALUE: 'ok',
    })
  })

  it('blocks network commands when network is disabled', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-sandbox-'))
    const detection: SandboxDetection = { backend: 'none', available: false, isolated: false, guarantee: 'none' }
    const result = prepareSandbox({ workspace: root, tempDir: path.join(root, 'tmp'), network: false, mode: 'prefer' }, 'curl https://example.com', detection)
    expect(result).toEqual({ error: 'Network access is disabled for this terminal task.' })
  })

  it('refuses Require mode without a backend', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-sandbox-'))
    const result = prepareSandbox({ workspace: root, tempDir: path.join(root, 'tmp'), network: true, mode: 'require' }, 'whoami', { backend: 'none', available: false, isolated: false, guarantee: 'none' })
    expect(result).toEqual({ error: 'Terminal sandbox is required, but no OS isolation backend is available.' })
  })

  it('blocks explicit paths outside the workspace', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-sandbox-'))
    const result = prepareSandbox({ workspace: root, tempDir: path.join(root, 'tmp'), network: true, mode: 'prefer' }, 'echo hi > C:\\Users\\Public\\outside.txt', { backend: 'none', available: false, isolated: false, guarantee: 'none' })
    expect(result).toEqual({ error: 'Workspace-only policy blocked a path outside the workspace.' })
  })

  it('allows isolated-backend redirects into /workspace and /tmp mounts', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-sandbox-'))
    const tempDir = path.join(root, 'tmp')
    expect(redirectTargetsOutsideWorkspace('echo ok > /workspace/out.txt', root, tempDir, true)).toBe(false)
    expect(redirectTargetsOutsideWorkspace('echo ok > /tmp/out.txt', root, tempDir, true)).toBe(false)
    expect(redirectTargetsOutsideWorkspace('echo ok > /home/outside.txt', root, tempDir, true)).toBe(true)
    const docker = prepareSandbox({ workspace: root, tempDir, network: false, mode: 'prefer', containerName: 'pit-sbx-path-test' }, 'echo ok > /workspace/out.txt', { backend: 'docker', available: true, isolated: true, guarantee: 'docker' })
    expect(docker).not.toHaveProperty('error')
    expect((docker as any).command).toContain('/workspace/out.txt')
  })

  it('rejects sibling path prefixes that share a string prefix without a separator', async () => {
    // Windows-style roots
    expect(pathIsInsideRoot('d:\\work\\file.txt', 'd:\\work')).toBe(true)
    expect(pathIsInsideRoot('d:\\work', 'd:\\work')).toBe(true)
    expect(pathIsInsideRoot('d:\\work-evil\\x', 'd:\\work')).toBe(false)
    // POSIX-style roots
    expect(pathIsInsideRoot('/work/file.txt', '/work')).toBe(true)
    expect(pathIsInsideRoot('/work', '/work')).toBe(true)
    expect(pathIsInsideRoot('/work-evil/x', '/work')).toBe(false)

    const parent = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-prefix-'))
    const workspace = path.join(parent, 'work')
    const sibling = path.join(parent, 'work-evil')
    const tempDir = path.join(workspace, 'tmp')
    await fs.promises.mkdir(workspace)
    await fs.promises.mkdir(sibling)
    await fs.promises.mkdir(tempDir)
    expect(redirectTargetsOutsideWorkspace(`echo x > ${path.join(workspace, 'ok.txt')}`, workspace, tempDir, false)).toBe(false)
    expect(redirectTargetsOutsideWorkspace(`echo x > ${path.join(sibling, 'leak.txt')}`, workspace, tempDir, false)).toBe(true)
  })

  it('recognizes common network tools', () => {
    expect(blockedNetworkCommand('Invoke-WebRequest https://example.com')).toBe(true)
    expect(blockedNetworkCommand('npm test')).toBe(false)
  })

  it('builds real isolated commands for Docker, WSL, bubblewrap, and macOS', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-sandbox-'))
    const policy = { workspace: root, tempDir: path.join(root, 'tmp'), network: false as const, mode: 'prefer' as const }
    const docker = prepareSandbox({ ...policy, containerName: 'pit-sbx-test-run' }, 'whoami', { backend: 'docker', available: true, isolated: true, guarantee: 'docker' })
    expect(docker).not.toHaveProperty('error'); expect((docker as any).command).toContain('docker run'); expect((docker as any).command).toContain('--pull never'); expect((docker as any).command).toContain('--name'); expect((docker as any).command).toContain('pit-sbx-test-run'); expect((docker as any).command).toContain('--network none')
    const wsl = prepareSandbox(policy, 'whoami', { backend: 'wsl-bwrap', available: true, isolated: true, distro: 'Ubuntu', guarantee: 'wsl' })
    expect((wsl as any).command).toContain('wsl.exe -d'); expect((wsl as any).command).toContain('--unshare-all')
    const bwrap = prepareSandbox(policy, 'whoami', { backend: 'bubblewrap', available: true, isolated: true, guarantee: 'bwrap' })
    expect((bwrap as any).command).toContain('--new-session'); expect((bwrap as any).command).toContain('--unshare-net')
    const mac = prepareSandbox({ ...policy, network: true }, 'whoami', { backend: 'sandbox-exec', available: true, isolated: true, guarantee: 'mac' })
    expect((mac as any).command).toContain('sandbox-exec'); expect((mac as any).command).toContain('(allow network*)')
  })

  it.skipIf(!dockerOnPath || !alpinePulled)('requires the alpine image probe for Docker availability (Docker daemon and alpine:3.20 required)', () => {
    expect(dockerImageAvailable('pit-agent-image-that-is-not-installed')).toBe(false)
    expect(typeof dockerImageAvailable('alpine:3.20')).toBe('boolean')
    expect(dockerImageAvailable('alpine:3.20')).toBe(true)
  })

  it('labels Job Object fallback as best effort and Require refuses it', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-sandbox-'))
    const detection: SandboxDetection = { backend: 'windows-job-object', available: true, isolated: false, guarantee: 'resource only' }
    const prefer = prepareSandbox({ workspace: root, tempDir: path.join(root, 'tmp'), network: true, mode: 'prefer' }, 'whoami', detection)
    expect((prefer as any).guardLabel).toBe('best-effort'); expect((prefer as any).isolated).toBe(false)
    const requireMode = prepareSandbox({ workspace: root, tempDir: path.join(root, 'tmp'), network: true, mode: 'require' }, 'whoami', detection)
    expect(requireMode).toEqual({ error: 'Terminal sandbox is required, but no OS isolation backend is available.' })
  })
})
