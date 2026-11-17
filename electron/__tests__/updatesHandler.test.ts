// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  appendDiagnosticsLog: vi.fn(),
  setFeedURL: vi.fn(),
  checkForUpdates: vi.fn(),
  quitAndInstall: vi.fn(),
  on: vi.fn(),
  autoUpdater: {
    setFeedURL: null as any,
    checkForUpdates: null as any,
    quitAndInstall: null as any,
    on: null as any,
    logger: null as unknown,
    autoDownload: false,
    autoInstallOnAppQuit: false,
    disableDifferentialDownload: false,
    allowPrerelease: false,
  },
}))

mocks.autoUpdater.setFeedURL = mocks.setFeedURL
mocks.autoUpdater.checkForUpdates = mocks.checkForUpdates
mocks.autoUpdater.quitAndInstall = mocks.quitAndInstall
mocks.autoUpdater.on = mocks.on

vi.mock('../diagnostics', () => ({ appendDiagnosticsLog: mocks.appendDiagnosticsLog }))
vi.mock('../../shared/brand', () => ({ APP_NAME: 'PIT Agent' }))
vi.mock('../updateFeed', () => ({
  resolveUpdateFeedUrl: (value?: string) => (value?.trim() || 'https://example.test/feed/').replace(/\/?$/, '/'),
}))
vi.mock('electron-updater', () => ({ default: { autoUpdater: mocks.autoUpdater } }))
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => 'C:/mock-profile' },
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => any) => { mocks.handlers.set(channel, handler) },
  },
}))
vi.mock('fs', () => ({
  default: {
    promises: {
      readFile: vi.fn(async () => JSON.stringify({ autoUpdate: true, updateChannel: 'stable' })),
    },
  },
}))

const previousFeed = process.env.VD_AGENT_UPDATE_URL

describe('updater handler', () => {
  beforeEach(async () => {
    delete process.env.VD_AGENT_UPDATE_URL
    mocks.handlers.clear()
    mocks.appendDiagnosticsLog.mockClear()
    mocks.setFeedURL.mockClear()
    mocks.checkForUpdates.mockReset()
    mocks.quitAndInstall.mockClear()
    mocks.on.mockClear()
    mocks.autoUpdater.disableDifferentialDownload = false
    mocks.autoUpdater.logger = null
    vi.resetModules()
    const { registerUpdateHandlers } = await import('../handlers/updates')
    registerUpdateHandlers(() => [])
  })

  afterEach(() => {
    if (previousFeed === undefined) delete process.env.VD_AGENT_UPDATE_URL
    else process.env.VD_AGENT_UPDATE_URL = previousFeed
  })

  it('awaits downloadPromise from checkForUpdates and reaches downloaded state', async () => {
    let downloadedHandler: ((info: { version: string }) => void) | undefined
    mocks.on.mockImplementation((event: string, handler: (...args: any[]) => void) => {
      if (event === 'update-downloaded') downloadedHandler = handler
    })
    // Re-register so listeners capture the mockImplementation above
    vi.resetModules()
    mocks.handlers.clear()
    const { registerUpdateHandlers, logUpdaterEvent } = await import('../handlers/updates')
    registerUpdateHandlers(() => [])

    let resolveDownload: (value?: unknown) => void = () => {}
    const downloadPromise = new Promise((resolve) => { resolveDownload = resolve })
    mocks.checkForUpdates.mockResolvedValue({ downloadPromise })

    const check = mocks.handlers.get('updates:check')!
    const pending = check()
    await vi.waitFor(() => expect(mocks.checkForUpdates).toHaveBeenCalled())
    downloadedHandler?.({ version: '1.3.1' })
    resolveDownload(['C:/tmp/update.exe'])
    const status = await pending
    expect(status).toMatchObject({ state: 'downloaded', version: '1.3.1' })

    logUpdaterEvent('info', 'update-downloaded 1.3.1')
    expect(mocks.appendDiagnosticsLog).toHaveBeenCalledWith(
      'C:/mock-profile',
      expect.objectContaining({ message: 'updater: update-downloaded 1.3.1' }),
    )
  })

  it('leaves differential download enabled (electron-updater falls back to full download)', () => {
    expect(mocks.autoUpdater.disableDifferentialDownload).toBe(false)
    expect(mocks.setFeedURL).toHaveBeenCalledWith({ provider: 'generic', url: 'https://example.test/feed/' })
  })
})
