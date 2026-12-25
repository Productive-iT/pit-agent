// @vitest-environment node
/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Regression coverage for the shared streaming client (electron/providerStream.ts)
 * through the normal ai:chat IPC handler (#91). Mocked fetch only: no request
 * leaves the machine.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>() }))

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
  loadRuntimeSettings: async () => ({}),
  resolveProviderApiKey: async (_provider: string, apiKey: string) => apiKey || 'stored-test-key-1234567890',
}))

import { registerAiHandlers } from '../handlers/ai'

const KEY = 'sk-local-test-key-1234567890'
let streamed: Array<{ channel: string; payload: any }> = []

registerAiHandlers(() => [{
  isDestroyed: () => false,
  webContents: { send: (channel: string, payload: any) => { streamed.push({ channel, payload }) } },
}] as any)

const baseConfig = (over: Record<string, unknown> = {}) => ({
  provider: 'ollama',
  apiKey: KEY,
  baseUrl: 'http://127.0.0.1:19401/v1',
  model: 'local-model',
  messages: [{ role: 'user', content: 'Hello' }],
  stream: true,
  autoSelect: false,
  ...over,
})

async function chat(config: Record<string, unknown>) {
  const handler = handlers.get('ai:chat')
  if (!handler) throw new Error('ai:chat handler was not registered')
  return handler({ sender: { id: 1 } }, config)
}

function stubFetch(impl: (url: string, init: any) => any) {
  const calls: Array<{ url: string; init: any; body: any }> = []
  const fake = vi.fn(async (url: any, init: any) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url: String(url), init, body })
    return impl(String(url), init)
  })
  vi.stubGlobal('fetch', fake)
  return calls
}

function sseResponse(chunks: string[]) {
  const encoder = new TextEncoder()
  let index = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(encoder.encode(chunks[index++]))
      else controller.close()
    },
  })
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'text/event-stream' : null },
    body,
    text: async () => '',
    json: async () => ({}),
  } as unknown as Response
}

function jsonResponse(payload: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'application/json' : null },
    body: null,
    text: async () => '',
    json: async () => payload,
  } as unknown as Response
}

function errorResponse(status: number, body: string) {
  return {
    ok: false,
    status,
    headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'text/plain' : null },
    body: null,
    text: async () => body,
    json: async () => ({}),
  } as unknown as Response
}

function hangingFetch() {
  return (_url: string, init: any) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })))
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('waitFor timed out')
}

const openAiChunk = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`
const anthropicDelta = (text: string) => `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}\n\n`

beforeEach(() => {
  streamed = []
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ai:chat shared streaming client regression (#91)', () => {
  it('streams an OpenAI-shape SSE response and broadcasts each token to the window', async () => {
    const calls = stubFetch(() => sseResponse([openAiChunk('Hel'), openAiChunk('lo'), 'data: [DONE]\n\n']))

    const result = await chat(baseConfig())

    expect(result).toMatchObject({ content: 'Hello', model: 'local-model' })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://127.0.0.1:19401/v1/chat/completions')
    expect(calls[0].body).toMatchObject({ model: 'local-model', stream: true, max_tokens: 8192 })
    expect(calls[0].body.messages).toEqual([{ role: 'user', content: 'Hello' }])
    expect(streamed).toEqual([
      { channel: 'ai:stream', payload: 'Hel' },
      { channel: 'ai:stream', payload: 'lo' },
    ])
  })

  it('returns the message content for an OpenAI-shape non-stream response', async () => {
    const calls = stubFetch(() => jsonResponse({ choices: [{ message: { content: 'Non-stream reply' } }] }))

    const result = await chat(baseConfig({ stream: false }))

    expect(result).toMatchObject({ content: 'Non-stream reply', model: 'local-model' })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://127.0.0.1:19401/v1/chat/completions')
    expect(calls[0].body).toMatchObject({ model: 'local-model', stream: false, max_tokens: 8192 })
    expect(streamed).toEqual([])
  })

  it('streams an Anthropic-shape response with system prompt and image content mapped by toAnthropicContent', async () => {
    const calls = stubFetch(() => sseResponse([
      'event: message_start\ndata: {"type":"message_start"}\n\n',
      anthropicDelta('Anthropic '),
      anthropicDelta('reply'),
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]))

    const result = await chat(baseConfig({
      provider: 'anthropic',
      baseUrl: 'http://127.0.0.1:19402',
      model: 'claude-local',
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
      ],
    }))

    expect(result).toMatchObject({ content: 'Anthropic reply', model: 'claude-local' })
    expect(streamed.map((item) => item.payload)).toEqual(['Anthropic ', 'reply'])
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://127.0.0.1:19402/v1/messages')
    expect(calls[0].init.headers).toMatchObject({
      'Content-Type': 'application/json',
      'x-api-key': KEY,
      'anthropic-version': '2023-06-01',
    })
    expect(calls[0].body).toMatchObject({ model: 'claude-local', max_tokens: 8192, stream: true })
    expect(calls[0].body.system).toBe('You are helpful.\n\nBe brief.')
    expect(calls[0].body.messages).toEqual([{
      role: 'user',
      content: [
        { type: 'text', text: 'What is this?' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      ],
    }])
    expect(calls[0].body.messages.some((message: any) => message.role === 'system')).toBe(false)
  })

  it('returns the Anthropic-shape non-stream response content', async () => {
    const calls = stubFetch(() => jsonResponse({ content: [{ type: 'text', text: 'Anthropic plain' }] }))

    const result = await chat(baseConfig({
      provider: 'anthropic',
      baseUrl: 'http://127.0.0.1:19403',
      model: 'claude-local',
      stream: false,
      messages: [{ role: 'user', content: 'Hello' }],
    }))

    expect(result).toMatchObject({ content: 'Anthropic plain', model: 'claude-local' })
    expect(calls[0].url).toBe('http://127.0.0.1:19403/v1/messages')
    expect(calls[0].body).toMatchObject({ model: 'claude-local', stream: false })
    expect(streamed).toEqual([])
  })

  it('reports an HTTP 401 error with the API key redacted', async () => {
    stubFetch(() => errorResponse(401, `Incorrect API key provided: ${KEY}`))

    const result = await chat(baseConfig({ model: 'auth-fail-model' }))

    expect(result.kind).toBeTruthy()
    expect(result.status).toBe(401)
    expect(result.error).toContain('API error (401)')
    expect(result.error).not.toContain(KEY)
    expect(result.error).toContain('[redacted]')
  })

  it('reports an HTTP 429 error with the API key redacted', async () => {
    stubFetch(() => errorResponse(429, `Rate limit reached for key ${KEY}`))

    const result = await chat(baseConfig({ model: 'rate-limit-model', baseUrl: 'http://127.0.0.1:19405/v1' }))

    expect(result.kind).toBe('retry-model')
    expect(result.status).toBe(429)
    expect(result.error).toContain('API error (429)')
    expect(result.error).not.toContain(KEY)
    expect(result.error).toContain('[redacted]')
  })

  it('returns Cancelled when ai:cancel aborts an in-flight OpenAI stream', async () => {
    const calls = stubFetch(hangingFetch())

    const pending = chat(baseConfig({ model: 'cancel-model', baseUrl: 'http://127.0.0.1:19406/v1' }))
    await waitFor(() => calls.length === 1)
    const cancelled = await handlers.get('ai:cancel')!({})
    expect(cancelled).toEqual({ success: true })

    const result = await pending
    expect(result).toMatchObject({ kind: 'cancelled' })
    expect(result.error).toMatch(/Cancelled$/)
    expect(streamed).toEqual([])
  })

  it('returns exactly Cancelled when ai:cancel aborts an in-flight Anthropic stream', async () => {
    const calls = stubFetch(hangingFetch())

    const pending = chat(baseConfig({
      provider: 'anthropic',
      baseUrl: 'http://127.0.0.1:19407',
      model: 'claude-cancel',
      messages: [{ role: 'user', content: 'Hello' }],
    }))
    await waitFor(() => calls.length === 1)
    await handlers.get('ai:cancel')!({})

    expect(await pending).toEqual({ error: 'Cancelled', kind: 'cancelled' })
    expect(streamed).toEqual([])
  })

  it('reassembles an SSE JSON event that is split across reads', async () => {
    stubFetch(() => sseResponse([
      'data: {"choices":[{"delta":{"con',
      'tent":"Split across reads"}}]}\n\ndata: {"choices":[{"delta":{"content":" Second"}}]}\n\ndata: [DONE]\n\n',
    ]))

    const result = await chat(baseConfig({ model: 'split-model', baseUrl: 'http://127.0.0.1:19408/v1' }))

    expect(result).toMatchObject({ content: 'Split across reads Second', model: 'split-model' })
    expect(streamed.map((item) => item.payload)).toEqual(['Split across reads', ' Second'])
  })
})
