// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<any>>(),
  available: vi.fn(() => false),
  encrypt: vi.fn(() => Buffer.from('encrypted-by-os')),
  read: vi.fn(async (): Promise<any> => { throw new Error('no saved settings') }),
  write: vi.fn(async (_path: string, _value: string) => {}),
  rename: vi.fn(async () => {}),
}))

vi.mock('electron', () => ({
  app: { getPath: () => 'C:/mock-profile', getAppPath: () => 'C:/mock-app', isPackaged: false },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => Promise<any>) => mocks.handlers.set(channel, handler) },
  BrowserWindow: class {},
  safeStorage: { isEncryptionAvailable: mocks.available, encryptString: mocks.encrypt, decryptString: vi.fn(), getSelectedStorageBackend: () => 'gnome_libsecret' },
}))
vi.mock('fs', () => ({ default: { promises: { readFile: mocks.read, writeFile: mocks.write, rename: mocks.rename }, existsSync: () => false } }))
vi.mock('node-pty', () => ({ spawn: vi.fn() }))
vi.mock('../browserTool', () => ({ closeBrowserSessions: vi.fn() }))

import { loadRuntimeSettings, registerSettingsHandlers } from '../handlers/settings'
import { resolveTerminalSpawnEnv } from '../handlers/terminal'
import { setActiveWorkspaceRegistry } from '../lib/workspaceRegistry'

describe('integrated terminal env filter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    setActiveWorkspaceRegistry(null)
    registerSettingsHandlers()
  })

  it('defaults terminalFilterEnv to false on settings load', async () => {
    const settings = await loadRuntimeSettings()
    expect(settings.terminalFilterEnv).toBe(false)
  })

  it('round-trips terminalFilterEnv false by default on save', async () => {
    mocks.available.mockReturnValue(true)
    const save = mocks.handlers.get('settings:save')!
    expect(await save(null, { providers: [], terminalFilterEnv: false })).toEqual({ success: true })
    const saved = JSON.parse(mocks.write.mock.calls[0][1])
    expect(saved.terminalFilterEnv).toBe(false)
  })

  it('leaves process.env unchanged when filtering is disabled', () => {
    const env = { PATH: '/bin', OPENAI_API_KEY: 'secret', HOME: '/home/u' }
    expect(resolveTerminalSpawnEnv(false, env)).toBe(env)
  })

  it('removes matching vars and keeps PATH HOME USERPROFILE when enabled', () => {
    const env = {
      PATH: '/bin',
      HOME: '/home/u',
      USERPROFILE: 'C:\\Users\\u',
      OPENAI_API_KEY: 'secret',
      SESSION_TOKEN: 'secret',
      SAFE_VALUE: 'ok',
    }
    expect(resolveTerminalSpawnEnv(true, env)).toEqual({
      PATH: '/bin',
      HOME: '/home/u',
      USERPROFILE: 'C:\\Users\\u',
      SAFE_VALUE: 'ok',
    })
  })
})
