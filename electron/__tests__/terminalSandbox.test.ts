import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blockedNetworkCommand, detectTerminalSandbox, filterTerminalEnv, prepareSandbox, type SandboxDetection } from '../terminalSandbox'

describe('terminal sandbox policy', () => {
  it('detects the Windows backend with an explicit boundary', () => {
    const result = detectTerminalSandbox('win32')
    expect(result.backend).toBe('windows-job-object')
    expect(result.guarantee).toMatch(/Job Object/i)
  })

  it('filters credential-like environment variables', () => {
    const filtered = filterTerminalEnv({ PATH: 'x', OPENAI_API_KEY: 'secret', SESSION_TOKEN: 'secret', SAFE_VALUE: 'ok' })
    expect(filtered).toEqual({ PATH: 'x', SAFE_VALUE: 'ok' })
  })

  it('blocks network commands when network is disabled', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-sandbox-'))
    const detection: SandboxDetection = { backend: 'none', available: false, guarantee: 'none' }
    const result = prepareSandbox({ workspace: root, tempDir: path.join(root, 'tmp'), network: false, mode: 'prefer' }, 'curl https://example.com', detection)
    expect(result).toEqual({ error: 'Network access is disabled for this terminal task.' })
  })

  it('refuses Require mode without a backend', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-sandbox-'))
    const result = prepareSandbox({ workspace: root, tempDir: path.join(root, 'tmp'), network: true, mode: 'require' }, 'whoami', { backend: 'none', available: false, guarantee: 'none' })
    expect(result).toEqual({ error: 'Terminal sandbox is required, but no supported backend is available.' })
  })

  it('blocks explicit paths outside the workspace', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-sandbox-'))
    const result = prepareSandbox({ workspace: root, tempDir: path.join(root, 'tmp'), network: true, mode: 'prefer' }, 'echo hi > C:\\Users\\Public\\outside.txt', { backend: 'none', available: false, guarantee: 'none' })
    expect(result).toEqual({ error: 'Workspace-only policy blocked a path outside the workspace.' })
  })

  it('recognizes common network tools', () => {
    expect(blockedNetworkCommand('Invoke-WebRequest https://example.com')).toBe(true)
    expect(blockedNetworkCommand('npm test')).toBe(false)
  })
})
