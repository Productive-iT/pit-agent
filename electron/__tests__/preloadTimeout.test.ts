import { beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()
vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld: vi.fn() }, ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn(), send: vi.fn() } }))

describe('local model preload timeout policy', () => {
  beforeEach(() => { invoke.mockReset(); vi.useFakeTimers() })
  it('allows long-running local model downloads without the 30 second timeout', async () => {
    let resolve!: (value: unknown) => void
    invoke.mockReturnValue(new Promise((r) => { resolve = r }))
    const { __testInvokeWithoutTimeout } = await import('../preload')
    const pending = __testInvokeWithoutTimeout('localModels:download', { name: 'large.gguf' })
    await vi.advanceTimersByTimeAsync(31_000)
    resolve({ downloadId: 'd1' })
    await expect(pending).resolves.toEqual({ downloadId: 'd1' })
  })
  it('gives sandbox image preparation a longer timeout than 30 seconds', async () => {
    invoke.mockReturnValue(new Promise(() => {}))
    const { __testInvokeWithTimeout } = await import('../preload')
    const pending = __testInvokeWithTimeout('terminalSandbox:prepareImage')
    const assertion = expect(pending).rejects.toThrow('IPC timeout: terminalSandbox:prepareImage did not respond in 360s')
    await vi.advanceTimersByTimeAsync(359_000)
    await vi.advanceTimersByTimeAsync(1_000)
    await assertion
  })
  it('keeps the 30 second timeout for ordinary IPC', async () => {
    invoke.mockReturnValue(new Promise(() => {}))
    const { __testInvokeWithTimeout } = await import('../preload')
    const pending = __testInvokeWithTimeout('settings:load')
    const assertion = expect(pending).rejects.toThrow('IPC timeout: settings:load did not respond in 30s')
    await vi.advanceTimersByTimeAsync(30_000)
    await assertion
  })
})
