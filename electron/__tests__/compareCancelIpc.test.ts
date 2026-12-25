// @vitest-environment node
/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * IPC validation for ai:compareCancel (#123): paneIndex omitted = Stop all,
 * paneIndex must be an integer inside the compare's pane count.
 * Mocked fetch only: no request leaves the machine.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const { handlers, state } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  state: { settings: { modelCompareEnabled: true, providers: [] as any[] } },
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: any[]) => any) => { handlers.set(channel, fn) },
    removeHandler: () => {},
    on: () => {},
  },
  app: { getPath: () => '/tmp', whenReady: async () => {} },
  BrowserWindow: class {},
  dialog: {},
  safeStorage: { isEncryptionAvailable: () => false },
  shell: {},
}))

vi.mock('../handlers/settings', () => ({
  loadRuntimeSettings: async () => state.settings,
  resolveProviderApiKey: async (_provider: string, apiKey: string) => apiKey || 'stored-test-key-1234567890',
}))

import { registerAiHandlers } from '../handlers/ai'

const providerFixture = () => ([
  { id: 'ollama', name: 'Ollama', apiKey: 'ollama', baseUrl: 'http://127.0.0.1:19411/v1', model: 'alpha', models: ['alpha'] },
  { id: 'lmstudio', name: 'LM Studio', apiKey: 'lm-studio', baseUrl: 'http://127.0.0.1:19412/v1', model: 'beta', models: ['beta'] },
  { id: 'llamacpp', name: 'llama.cpp', apiKey: 'llama-cpp', baseUrl: 'http://127.0.0.1:19413/v1', model: 'gamma', models: ['gamma'] },
])

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await sleep(5)
  }
  throw new Error('waitFor timed out')
}

let calls: Array<{ model: string; signal: AbortSignal }> = []

function installHangingFetch() {
  calls = []
  const encoder = new TextEncoder()
  const impl = vi.fn(async (_url: string, init: any) => {
    const body = JSON.parse(String(init.body || '{}'))
    calls.push({ model: body.model, signal: init.signal })
    const bodyStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: `${body.model}-part ` } }] })}\n\n`))
        init.signal.addEventListener('abort', () => {
          try { controller.error(Object.assign(new Error('Aborted'), { name: 'AbortError' })) } catch { /* already closed */ }
        })
      },
    })
    return {
      ok: true, status: 200,
      headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'text/event-stream' : null },
      body: bodyStream, text: async () => '', json: async () => ({}),
    } as any
  })
  vi.stubGlobal('fetch', impl)
}

const handler = (channel: string) => {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`${channel} handler was not registered`)
  return fn
}

const makeSender = (id: number) => {
  const events: any[] = []
  return { id, send: (channel: string, event: any) => { events.push({ channel, ...event }) }, events }
}

beforeEach(() => {
  state.settings = { modelCompareEnabled: true, providers: providerFixture() }
  // Register after stubbing fetch: the compare service captures fetch when the handlers are created.
  installHangingFetch()
  registerAiHandlers(() => [])
})

describe('ai:compareCancel IPC validation (#123)', () => {
  it('cancels one pane with a valid index, rejects invalid indexes, and keeps Stop all when the index is omitted', async () => {
    const sender = makeSender(1)
    const other = makeSender(2)
    const ipcSender = { id: 1, send: sender.send }
    const startResult = await handler('ai:compareStart')({ sender: ipcSender }, {
      prompt: 'Compare this prompt',
      models: [
        { providerId: 'ollama', model: 'alpha' },
        { providerId: 'lmstudio', model: 'beta' },
        { providerId: 'llamacpp', model: 'gamma' },
      ],
      conversationId: 'session-compare',
      context: '',
      history: [],
      confirmedRemote: false,
    })
    expect('compareId' in startResult).toBe(true)
    if (!('compareId' in startResult)) return
    const compareId = startResult.compareId as string
    await waitFor(() => calls.length === 3)

    // Non-integer or wrong-type indexes are rejected before any abort.
    const invalidValues: unknown[] = ['0', 1.5, Number.NaN, Infinity, {}, true]
    for (const value of invalidValues) {
      const result = await handler('ai:compareCancel')({ sender: ipcSender }, compareId, value)
      expect(result).toEqual({ success: false, error: 'Invalid pane index.' })
    }
    expect(calls.every((call) => !call.signal.aborted)).toBe(true)

    // Integer indexes outside 0..paneCount-1 and other senders cannot abort a pane.
    for (const value of [-1, 3, 99]) {
      const result = await handler('ai:compareCancel')({ sender: ipcSender }, compareId, value)
      expect(result).toEqual({ success: false, error: 'Pane is not active.' })
    }
    expect(await handler('ai:compareCancel')({ sender: { id: 2, send: other.send } }, compareId, 0)).toEqual({ success: false, error: 'Pane is not active.' })
    expect(calls.every((call) => !call.signal.aborted)).toBe(true)

    // Valid pane index aborts only that pane's request and event stream.
    expect(await handler('ai:compareCancel')({ sender: ipcSender }, compareId, 1)).toEqual({ success: true })
    await waitFor(() => sender.events.some((event) => event.streamIndex === 1 && event.type === 'cancelled'))
    expect(calls[1].signal.aborted).toBe(true)
    expect(calls.filter((call) => call.signal.aborted)).toHaveLength(1)
    expect(sender.events.find((event) => event.streamIndex === 1 && event.type === 'cancelled')).toMatchObject({ text: 'beta-part ' })

    // Omitted pane index still means Stop all (backward compatible).
    expect(await handler('ai:compareCancel')({ sender: ipcSender }, compareId)).toEqual({ success: true })
    await waitFor(() => [0, 2].every((index) => sender.events.some((event) => event.streamIndex === index && event.type === 'cancelled')))
    expect(calls.filter((call) => call.signal.aborted)).toHaveLength(3)
    expect(other.events).toHaveLength(0)
    expect(await handler('ai:compareCancel')({ sender: ipcSender }, compareId)).toEqual({ success: false })
  })
})
