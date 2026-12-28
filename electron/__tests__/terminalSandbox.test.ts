import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { blockedNetworkCommand, detectTerminalSandbox, dockerImageAvailable, filterTerminalEnv, pathIsInsideRoot, prepareSandbox, redirectTargetsOutsideWorkspace, sandboxRootMountName, type SandboxDetection } from '../terminalSandbox'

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

  it('keeps the macOS profile resolved and writes only to roots, temp, /dev/null and /dev/tty', async () => {
    const root = fs.realpathSync(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-sandbox-mac-')))
    const tempDir = path.join(root, 'tmp')
    const offline = prepareSandbox({ workspace: root, tempDir, network: false, mode: 'prefer' }, 'echo ok', { backend: 'sandbox-exec', available: true, isolated: true, guarantee: 'mac' })
    const command = (offline as any).command as string
    expect(command).toContain('(deny default)')
    expect(command).toContain('(allow file-read*')
    expect(command).toContain(JSON.stringify(root))
    expect(command).toContain(JSON.stringify(tempDir))
    expect(command).toContain('/private/etc')
    expect(command).toContain('(allow file-read-metadata)')
    expect(command).toContain('(allow process-exec) (allow process-fork) (allow signal) (allow sysctl-read)')
    expect(command).toContain('(deny network*)')
    const writeClause = command.slice(command.indexOf('(allow file-write*'), command.indexOf('(deny network*)'))
    expect(writeClause).toContain(`(subpath ${JSON.stringify(root)})`)
    expect(writeClause).toContain(`(subpath ${JSON.stringify(tempDir)})`)
    expect(writeClause).toContain('(literal "/dev/null")')
    expect(writeClause).toContain('(literal "/dev/tty")')
    expect(writeClause).not.toContain('"/dev"')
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

describe('agent sandbox multi-root mounts', () => {
  const dockerDetection: SandboxDetection = { backend: 'docker', available: true, isolated: true, guarantee: 'docker' }
  const bwrapDetection: SandboxDetection = { backend: 'bubblewrap', available: true, isolated: true, guarantee: 'bwrap' }
  const wslDetection: SandboxDetection = { backend: 'wsl-bwrap', available: true, isolated: true, distro: 'Ubuntu', guarantee: 'wsl' }
  const macDetection: SandboxDetection = { backend: 'sandbox-exec', available: true, isolated: true, guarantee: 'mac' }

  async function twoRoots() {
    const base = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-sbx-roots-'))
    const alpha = path.join(base, 'alpha')
    const beta = path.join(base, 'beta')
    await fs.promises.mkdir(alpha)
    await fs.promises.mkdir(beta)
    return { base, alpha, beta, tempDir: path.join(base, 'tmp') }
  }

  it('mounts every workspace root for Docker and makes the primary root the working directory', async () => {
    const { alpha, beta, tempDir } = await twoRoots()
    const result = prepareSandbox({ workspace: alpha, roots: [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }], primaryRootPath: beta, tempDir, network: true, mode: 'prefer' }, 'whoami', dockerDetection)
    expect(result).not.toHaveProperty('error')
    const command = (result as any).command as string
    const alphaMount = `/workspace/${sandboxRootMountName('alpha', alpha)}`
    const betaMount = `/workspace/${sandboxRootMountName('beta', beta)}`
    expect(command).toContain(`${alpha}:${alphaMount}`)
    expect(command).toContain(`${beta}:${betaMount}`)
    expect(command).toContain(`-w ${betaMount}`)
    expect(command.indexOf(`${beta}:${betaMount}`)).toBeLessThan(command.indexOf(`${alpha}:${alphaMount}`))
  })

  it('keeps the existing /workspace mount for a single root', async () => {
    const { alpha, tempDir } = await twoRoots()
    const namedMount = `/workspace/${sandboxRootMountName('alpha', alpha)}`
    const legacy = prepareSandbox({ workspace: alpha, tempDir, network: true, mode: 'prefer' }, 'whoami', dockerDetection)
    expect((legacy as any).command).toContain(`${alpha}:/workspace"`)
    expect((legacy as any).command).toContain('-w /workspace ')
    expect((legacy as any).command).not.toContain(namedMount)
    const single = prepareSandbox({ workspace: alpha, roots: [{ path: alpha, name: 'alpha' }], primaryRootPath: alpha, tempDir, network: true, mode: 'prefer' }, 'whoami', dockerDetection)
    expect((single as any).command).toContain(`${alpha}:/workspace"`)
    expect((single as any).command).not.toContain(namedMount)
  })

  it('gives equal root names stable path-based mounts that do not depend on root order', async () => {
    const { alpha, beta, tempDir } = await twoRoots()
    const alphaMount = `/workspace/${sandboxRootMountName('app', alpha)}`
    const betaMount = `/workspace/${sandboxRootMountName('app', beta)}`
    expect(alphaMount).not.toBe(betaMount)
    expect(alphaMount.startsWith('/workspace/app-')).toBe(true)
    const forward = (prepareSandbox({ workspace: alpha, roots: [{ path: alpha, name: 'app' }, { path: beta, name: 'app' }], primaryRootPath: alpha, tempDir, network: true, mode: 'prefer' }, 'whoami', dockerDetection) as any).command as string
    const reversed = (prepareSandbox({ workspace: beta, roots: [{ path: beta, name: 'app' }, { path: alpha, name: 'app' }], primaryRootPath: beta, tempDir, network: true, mode: 'prefer' }, 'whoami', dockerDetection) as any).command as string
    expect(forward).toContain(`${alpha}:${alphaMount}`)
    expect(forward).toContain(`${beta}:${betaMount}`)
    expect(reversed).toContain(`${alpha}:${alphaMount}`)
    expect(reversed).toContain(`${beta}:${betaMount}`)
  })

  it('binds every root for bubblewrap, WSL and macOS', async () => {
    const { alpha, beta, tempDir } = await twoRoots()
    const policy = { workspace: alpha, roots: [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }], primaryRootPath: alpha, tempDir, network: true, mode: 'prefer' as const }
    const alphaMount = `/workspace/${sandboxRootMountName('alpha', alpha)}`
    const betaMount = `/workspace/${sandboxRootMountName('beta', beta)}`
    const bwrap = (prepareSandbox(policy, 'whoami', bwrapDetection) as any).command as string
    expect(bwrap).toContain(`${alpha}' ${alphaMount}`)
    expect(bwrap).toContain(`${beta}' ${betaMount}`)
    expect(bwrap).toContain(`--chdir ${alphaMount}`)
    const wsl = (prepareSandbox(policy, 'whoami', wslDetection) as any).command as string
    expect(wsl).toContain(alphaMount)
    expect(wsl).toContain(betaMount)
    expect(wsl).toContain(`--chdir ${alphaMount}`)
    const mac = (prepareSandbox(policy, 'whoami', macDetection) as any).command as string
    expect(mac).toContain(JSON.stringify(alpha))
    expect(mac).toContain(JSON.stringify(beta))
  })

  it('allows host redirects inside any mounted root and blocks paths outside all roots', async () => {
    const { base, alpha, beta, tempDir } = await twoRoots()
    expect(redirectTargetsOutsideWorkspace(`echo x > ${path.join(beta, 'out.txt')}`, alpha, tempDir, false, [beta])).toBe(false)
    expect(redirectTargetsOutsideWorkspace(`echo x > ${path.join(base, 'out.txt')}`, alpha, tempDir, false, [beta])).toBe(true)
    const allowed = prepareSandbox({ workspace: alpha, roots: [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }], primaryRootPath: alpha, tempDir, network: true, mode: 'prefer' }, `echo x > ${path.join(beta, 'out.txt')}`, { backend: 'none', available: false, isolated: false, guarantee: 'none' })
    expect(allowed).not.toHaveProperty('error')
    const blocked = prepareSandbox({ workspace: alpha, roots: [{ path: alpha, name: 'alpha' }, { path: beta, name: 'beta' }], primaryRootPath: alpha, tempDir, network: true, mode: 'prefer' }, `echo x > ${path.join(base, 'out.txt')}`, { backend: 'none', available: false, isolated: false, guarantee: 'none' })
    expect(blocked).toEqual({ error: 'Workspace-only policy blocked a path outside the workspace.' })
  })

  it('skips missing roots and home/drive roots, and refuses when no usable root is left', async () => {
    const { base, alpha, beta, tempDir } = await twoRoots()
    const missing = path.join(base, 'missing')
    const skipped = prepareSandbox({ workspace: missing, roots: [{ path: missing }, { path: beta, name: 'beta' }], primaryRootPath: missing, tempDir, network: true, mode: 'prefer' }, 'whoami', dockerDetection)
    expect(skipped).not.toHaveProperty('error')
    expect((skipped as any).command).toContain(`${beta}:/workspace/${sandboxRootMountName('beta', beta)}`)
    expect((skipped as any).command).toContain(`-w /workspace/${sandboxRootMountName('beta', beta)}`)
    const homeSkipped = prepareSandbox({ workspace: os.homedir(), roots: [os.homedir(), alpha], primaryRootPath: alpha, tempDir, network: true, mode: 'prefer' }, 'whoami', dockerDetection)
    expect(homeSkipped).not.toHaveProperty('error')
    expect((homeSkipped as any).command).toContain(`${alpha}:/workspace"`)
    expect((homeSkipped as any).command).not.toContain(`${os.homedir()}:/workspace`)
    const none = prepareSandbox({ workspace: missing, tempDir, network: true, mode: 'prefer' }, 'whoami', dockerDetection)
    expect(none).toEqual({ error: 'Sandbox workspace is unavailable.' })
  })
})
