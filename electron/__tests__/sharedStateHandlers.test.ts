// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  listeners: new Map<string, (...args: any[]) => any>(),
  windows: new Map<object, any>(),
  dialogCalls: 0,
  showOpenDialog: async (_host: any, _options: any): Promise<{ canceled: boolean; filePaths: string[] }> => ({
    canceled: true,
    filePaths: [],
  }),
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    fromWebContents: (contents: object) => mocks.windows.get(contents) ?? null,
  },
  dialog: {
    showOpenDialog: (host: any, options: any) => {
      mocks.dialogCalls += 1
      return mocks.showOpenDialog(host, options)
    },
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => any) => { mocks.handlers.set(channel, handler) },
    on: (channel: string, listener: (...args: any[]) => any) => { mocks.listeners.set(channel, listener) },
  },
}))

import { SharedStateStore } from '../sharedState'
import { registerSharedStateHandlers } from '../handlers/sharedState'
import type { SharedAppState } from '../../src/types'

function makeContents() {
  const contents: any = {
    destroyed: false,
    isDestroyed() { return contents.destroyed },
    send: vi.fn(),
  }
  return contents
}

function makeWindow(contents: any) {
  const window: any = {
    destroyed: false,
    isDestroyed() { return window.destroyed },
    webContents: contents,
  }
  return window
}

function state(workspacePath: string, overrides: Partial<SharedAppState> = {}): SharedAppState {
  return {
    version: 1,
    workspacePath,
    files: [],
    selectedFile: null,
    openFiles: [],
    fileContent: '',
    fileDirty: false,
    dirtyFiles: [],
    gitStatus: null,
    gitLog: [],
    settings: { providers: [{ id: 'p1', name: 'Provider', apiKey: 'secret', baseUrl: '', model: '' }] } as unknown as SharedAppState['settings'],
    messages: [],
    currentSessionId: null,
    planMode: false,
    terminalTabs: [],
    activeTerminalTab: null,
    terminalEntries: [],
    ...overrides,
  }
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

let sharedState: SharedStateStore
let trusted: Set<string>
let mainContents: any
let ideContents: any
let mainWindow: any
let ideWindow: any
let renderers: any[]
let publish: (event: { sender: any }, next: SharedAppState) => Promise<void>

beforeEach(() => {
  mocks.handlers.clear()
  mocks.listeners.clear()
  mocks.windows.clear()
  mocks.dialogCalls = 0
  mocks.showOpenDialog = async () => ({ canceled: true, filePaths: [] })

  mainContents = makeContents()
  mainWindow = makeWindow(mainContents)
  ideContents = makeContents()
  ideWindow = makeWindow(ideContents)
  mocks.windows.set(mainContents, mainWindow)
  mocks.windows.set(ideContents, ideWindow)
  renderers = [mainWindow, ideWindow]

  sharedState = new SharedStateStore()
  trusted = new Set(['c:/trusted'])
  registerSharedStateHandlers({
    sharedState,
    getMainWindow: () => mainWindow,
    getIdeWindow: () => ideWindow,
    getRendererWindows: () => renderers,
    isWorkspaceTrusted: (workspace) => trusted.has(workspace.toLowerCase()),
    rememberWorkspace: async (workspace) => { trusted.add(workspace.toLowerCase()) },
    isDirtyStateLocked: () => false,
  })
  publish = mocks.listeners.get('shared-state:publish')!
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('shared-state:publish handler replay and trust gate', () => {
  it('drops a queued publish from a sender that closed during the trust dialog without throwing', async () => {
    const rejections: unknown[] = []
    const onRejection = (reason: unknown) => { rejections.push(reason) }
    process.on('unhandledRejection', onRejection)

    try {
      let resolveDialog!: (value: { canceled: boolean; filePaths: string[] }) => void
      mocks.showOpenDialog = () => new Promise((resolve) => { resolveDialog = resolve })

      const first = publish({ sender: mainContents }, state('C:/untrusted-a'))
      await tick()
      expect(mocks.dialogCalls).toBe(1)

      // A second window queues a publish while the first prompt is open.
      await publish({ sender: ideContents }, state('C:/trusted', { fileContent: 'queued' }))
      expect(sharedState.get()).toBeNull()

      // The queued sender window closes before the dialog closes.
      ideContents.destroyed = true
      ideWindow.destroyed = true
      renderers = [mainWindow]

      resolveDialog({ canceled: true, filePaths: [] })
      await first
      await tick()
      await tick()

      expect(sharedState.get()).toBeNull()
      expect(mocks.dialogCalls).toBe(1)
      expect(ideContents.send).not.toHaveBeenCalled()
      expect(mainContents.send).toHaveBeenCalledWith('workspace:trust-rejected', expect.objectContaining({ path: 'C:/untrusted-a' }))
      expect(rejections).toEqual([])
    } finally {
      process.off('unhandledRejection', onRejection)
    }
  })

  it('replays a queued publish from a live sender once the trust dialog closes', async () => {
    let resolveDialog!: (value: { canceled: boolean; filePaths: string[] }) => void
    mocks.showOpenDialog = () => new Promise((resolve) => { resolveDialog = resolve })

    const first = publish({ sender: mainContents }, state('C:/untrusted-a'))
    await tick()
    await publish({ sender: ideContents }, state('C:/trusted', { fileContent: 'queued' }))

    resolveDialog({ canceled: true, filePaths: [] })
    await first
    await tick()

    expect(sharedState.get()).toMatchObject({ workspacePath: 'C:/trusted', fileContent: 'queued' })
    expect(mocks.dialogCalls).toBe(1)
    expect(ideContents.send).not.toHaveBeenCalled()
    expect(mainContents.send).toHaveBeenCalledWith('shared-state:changed', expect.objectContaining({ workspacePath: 'C:/trusted' }))
    const safe = mainContents.send.mock.calls.find((call: any[]) => call[0] === 'shared-state:changed')?.[1]
    expect(safe.settings.providers[0].apiKey).toBe('')
  })

  it('does not revert a confirmed workspace switch with a stale queued publish from the old workspace', async () => {
    sharedState.set(state('C:/trusted', { fileContent: 'old opened file' }))

    let resolveDialog!: (value: { canceled: boolean; filePaths: string[] }) => void
    mocks.showOpenDialog = () => new Promise((resolve) => { resolveDialog = resolve })

    // Main window asks to switch to an untrusted workspace; the trust dialog opens.
    const switching = publish({ sender: mainContents }, state('C:/untrusted-b', { fileContent: 'new workspace file' }))
    await tick()
    expect(mocks.dialogCalls).toBe(1)

    // The other window still publishes the old workspace snapshot while the dialog is open.
    await publish({ sender: ideContents }, state('C:/trusted', { fileContent: 'stale old snapshot' }))

    // The user confirms the switch to a trusted folder.
    resolveDialog({ canceled: false, filePaths: ['C:/confirmed'] })
    await switching
    await tick()

    expect(sharedState.get()).toMatchObject({ workspacePath: 'C:/confirmed', fileContent: 'new workspace file' })
    expect(mocks.dialogCalls).toBe(1)
    const broadcastStates = ideContents.send.mock.calls
      .filter((call: any[]) => call[0] === 'shared-state:changed')
      .map((call: any[]) => call[1])
    expect(broadcastStates).toHaveLength(1)
    expect(broadcastStates[0]).toMatchObject({ workspacePath: 'C:/confirmed', fileContent: 'new workspace file' })
  })

  it('skips workspace:trust-rejected when the prompting sender closes mid-dialog', async () => {
    let resolveDialog!: (value: { canceled: boolean; filePaths: string[] }) => void
    mocks.showOpenDialog = () => new Promise((resolve) => { resolveDialog = resolve })

    renderers = [mainWindow]
    const prompting = publish({ sender: ideContents }, state('C:/untrusted-c'))
    await tick()
    expect(mocks.dialogCalls).toBe(1)

    ideContents.destroyed = true
    ideWindow.destroyed = true
    resolveDialog({ canceled: true, filePaths: [] })
    await expect(prompting).resolves.toBeUndefined()
    await tick()

    expect(ideContents.send).not.toHaveBeenCalled()
    expect(sharedState.get()).toBeNull()
  })

  it('ignores a publish from an already destroyed sender and allows a sender without isDestroyed', async () => {
    ideContents.destroyed = true
    ideWindow.destroyed = true
    await publish({ sender: ideContents }, state('C:/untrusted-d'))
    expect(mocks.dialogCalls).toBe(0)
    expect(sharedState.get()).toBeNull()

    const legacySender = { send: vi.fn() }
    mocks.windows.set(legacySender, mainWindow)
    await publish({ sender: legacySender }, state('C:/trusted'))
    expect(sharedState.get()?.workspacePath).toBe('C:/trusted')
  })
})
