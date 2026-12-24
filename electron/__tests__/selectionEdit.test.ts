import { describe, expect, it, vi } from 'vitest'
import { SELECTION_EDIT_MAX_SELECTION_CHARS, type SelectionEditStreamEvent } from '../../src/lib/selectionEdit'
import { SELECTION_EDIT_STREAM_CHANNEL, createSelectionEditService, type SelectionEditSender } from '../selectionEdit'
import { normalizeAdvancedSettings } from '../../src/lib/advancedSettings'

const localProvider = { id: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKey: 'ollama', model: 'qwen2.5-coder:7b' }
const remoteProvider = { id: 'groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: '', hasKey: true, model: 'llama-3.3-70b-versatile' }

function settings(over: Record<string, unknown> = {}) {
  return {
    selectionEditEnabled: true,
    selectionEditAllowRemote: false,
    activeProvider: 'ollama',
    providers: [localProvider, remoteProvider],
    ...over,
  }
}

const request = {
  path: 'C:/workspace/private-folder/src/app.ts',
  language: 'typescript',
  selection: 'const a = 1',
  before: 'const x = 0\n',
  after: '\nconst z = 3',
  instruction: 'rename a to beta',
}

function sseFetch(chunks: string[]) {
  const encoder = new TextEncoder()
  return vi.fn(async () => {
    let index = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index < chunks.length) {
          const token = chunks[index++]
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: token } }] })}\n\n`))
          return
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    })
    return {
      ok: true,
      status: 200,
      headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'text/event-stream' : null },
      body,
      text: async () => '',
      json: async () => ({}),
    } as any
  })
}

function makeSender(id = 1) {
  const events: Array<{ channel: string } & SelectionEditStreamEvent> = []
  const sender: SelectionEditSender = { id, send: (channel, event) => { events.push({ channel, ...event } as any) } }
  return { sender, events }
}

let counter = 0
function service(over: Partial<Parameters<typeof createSelectionEditService>[0]> = {}) {
  counter = 0
  return createSelectionEditService({
    loadSettings: async () => settings(),
    resolveApiKey: async (_id, key) => key || 'stored-secret-key-1234',
    fetchImpl: sseFetch(['const ', 'beta = 1']) as any,
    randomId: () => `req-${++counter}`,
    ...over,
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('waitFor timed out')
}

describe('main-process selection edit service (#87)', () => {
  it('is off by default in normalized settings', () => {
    const parsed = normalizeAdvancedSettings()
    expect(parsed.selectionEditEnabled).toBe(false)
    expect(parsed.selectionEditAllowRemote).toBe(false)
  })

  it('does not call the provider while disabled', async () => {
    const fetchImpl = sseFetch(['x'])
    const { sender, events } = makeSender()
    const svc = service({ loadSettings: async () => settings({ selectionEditEnabled: false }), fetchImpl: fetchImpl as any })
    svc.start(request, sender)
    await waitFor(() => events.length > 0)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(events).toEqual([{ channel: SELECTION_EDIT_STREAM_CHANNEL, requestId: 'req-1', type: 'done', text: '' }])
  })

  it('streams loopback chunks and the done event to the sender window only', async () => {
    const fetchImpl = sseFetch(['const ', 'beta = 1'])
    const { sender, events } = makeSender(1)
    const other = makeSender(2)
    const svc = service({ fetchImpl: fetchImpl as any })
    const { requestId } = svc.start(request, sender)
    expect(requestId).toBe('req-1')
    await waitFor(() => events.some((event) => event.type === 'done'))

    expect(other.events).toHaveLength(0)
    expect(events.every((event) => event.channel === SELECTION_EDIT_STREAM_CHANNEL)).toBe(true)
    expect(events.filter((event) => event.type === 'chunk').map((event) => (event as any).text)).toEqual(['const ', 'beta = 1'])
    expect(events[events.length - 1]).toMatchObject({ type: 'done', text: 'const beta = 1', model: 'qwen2.5-coder:7b' })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0] as any[]
    expect(url).toBe('http://localhost:11434/v1/chat/completions')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    const body = JSON.parse(init.body)
    expect(body.stream).toBe(true)
    expect(body.max_tokens).toBeGreaterThanOrEqual(1024)
    expect(body.max_tokens).toBeLessThanOrEqual(4096)
    expect(body.messages[1].content).toContain('File: app.ts')
    expect(body.messages[1].content).not.toContain('private-folder')
    expect(body.messages[1].content).toContain('rename a to beta')
    expect(init.body).not.toContain('apiKey')
  })

  it('blocks remote providers unless the remote opt-in is on', async () => {
    const blockedFetch = sseFetch(['nope'])
    const blockedSender = makeSender()
    const blocked = service({ loadSettings: async () => settings({ activeProvider: 'groq' }), fetchImpl: blockedFetch as any })
    blocked.start(request, blockedSender.sender)
    await waitFor(() => blockedSender.events.length > 0)
    expect(blockedFetch).not.toHaveBeenCalled()
    expect(blockedSender.events[blockedSender.events.length - 1]).toMatchObject({ type: 'done', text: '' })

    const allowedFetch = sseFetch(['ok'])
    const allowedSender = makeSender()
    const allowed = service({ loadSettings: async () => settings({ activeProvider: 'groq', selectionEditAllowRemote: true }), fetchImpl: allowedFetch as any })
    allowed.start(request, allowedSender.sender)
    await waitFor(() => allowedSender.events.some((event) => event.type === 'done'))
    expect(allowedFetch).toHaveBeenCalledTimes(1)
  })

  it('returns nothing for excluded secret paths', async () => {
    const fetchImpl = sseFetch(['never'])
    const { sender, events } = makeSender()
    const svc = service({ fetchImpl: fetchImpl as any })
    svc.start({ ...request, path: 'C:/workspace/.env' }, sender)
    await waitFor(() => events.length > 0)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(events).toEqual([{ channel: SELECTION_EDIT_STREAM_CHANNEL, requestId: 'req-1', type: 'done', text: '' }])
  })

  it('defers run so an excluded path emits done only after start returns the requestId', async () => {
    const fetchImpl = sseFetch(['never'])
    const { sender, events } = makeSender()
    const svc = service({ fetchImpl: fetchImpl as any })
    const { requestId } = svc.start({ ...request, path: 'C:/workspace/.env' }, sender)
    expect(requestId).toBe('req-1')
    expect(events).toHaveLength(0)
    await waitFor(() => events.length > 0)
    expect(events).toEqual([{ channel: SELECTION_EDIT_STREAM_CHANNEL, requestId: 'req-1', type: 'done', text: '' }])
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('processes a final SSE data line that has no trailing newline', async () => {
    const encoder = new TextEncoder()
    const fetchImpl = vi.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const first = `data: ${JSON.stringify({ choices: [{ delta: { content: 'first ' } }] })}\n\n`
          const last = `data: ${JSON.stringify({ choices: [{ delta: { content: 'last' } }] })}`
          controller.enqueue(encoder.encode(first + last))
          controller.close()
        },
      })
      return {
        ok: true,
        status: 200,
        headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'text/event-stream' : null },
        body,
        text: async () => '',
        json: async () => ({}),
      } as any
    })
    const { sender, events } = makeSender()
    const svc = service({ fetchImpl: fetchImpl as any })
    svc.start(request, sender)
    await waitFor(() => events.some((event) => event.type === 'done'))
    expect(events.filter((event) => event.type === 'chunk').map((event) => (event as any).text)).toEqual(['first ', 'last'])
    expect(events[events.length - 1]).toMatchObject({ type: 'done', text: 'first last' })
  })

  it('aborts the in-flight request on cancel scoped by sender', async () => {
    let capturedSignal: AbortSignal | null = null
    const fetchImpl = vi.fn((_url: string, init: any) => new Promise((_resolve, reject) => {
      capturedSignal = init.signal
      init.signal.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      })
    }))
    const { sender, events } = makeSender(7)
    const svc = service({ fetchImpl: fetchImpl as any })
    const { requestId } = svc.start(request, sender)
    await waitFor(() => capturedSignal !== null)

    expect(svc.cancel(requestId, 8)).toBe(false)
    expect(capturedSignal!.aborted).toBe(false)
    expect(svc.cancel(requestId, 7)).toBe(true)
    expect(capturedSignal!.aborted).toBe(true)
    await waitFor(() => events.some((event) => event.type === 'cancelled'))
    expect(events.some((event) => event.type === 'done')).toBe(false)
    expect(svc.activeCount()).toBe(0)
  })

  it('times out after the configured limit', async () => {
    const fetchImpl = vi.fn((_url: string, init: any) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      })
    }))
    const { sender, events } = makeSender()
    const svc = service({ fetchImpl: fetchImpl as any, timeoutMs: 25 })
    svc.start(request, sender)
    await waitFor(() => events.some((event) => event.type === 'error' || event.type === 'done'))
    expect(events[events.length - 1]).toMatchObject({ type: 'error', error: 'Selection edit timed out.' })
  })

  it('redacts keys in errors and caps the message at 300 chars', async () => {
    const apiKey = 'sk-live-secret-key-123456'
    const fetchImpl = vi.fn(async () => { throw new Error(`${apiKey} ${'x'.repeat(600)}`) })
    const { sender, events } = makeSender()
    const svc = service({
      loadSettings: async () => settings({ activeProvider: 'ollama', providers: [{ ...localProvider, baseUrl: 'https://remote.example/v1' }], selectionEditAllowRemote: true }),
      resolveApiKey: async () => apiKey,
      fetchImpl: fetchImpl as any,
    })
    svc.start(request, sender)
    await waitFor(() => events.some((event) => event.type === 'error'))
    const errorEvent = events[events.length - 1] as any
    expect(errorEvent.type).toBe('error')
    expect(errorEvent.error).not.toContain(apiKey)
    expect(errorEvent.error).toContain('[redacted]')
    expect(errorEvent.error.length).toBeLessThanOrEqual(300)
  })

  it('passes signal and maxTokens to the built-in local model', async () => {
    let captured: any = null
    const chatLocal = vi.fn(async (_prompt: string, options: any) => {
      captured = options
      options?.onChunk?.('local ')
      options?.onChunk?.('edit')
      return 'local edit'
    })
    const { sender, events } = makeSender()
    const svc = service({
      loadSettings: async () => settings({ activeProvider: 'pit_local', providers: [{ id: 'pit_local', model: 'built-in-local' }] }),
      chatLocal,
    })
    svc.start(request, sender)
    await waitFor(() => events.some((event) => event.type === 'done'))
    expect(chatLocal).toHaveBeenCalledTimes(1)
    expect(captured.signal).toBeInstanceOf(AbortSignal)
    expect(captured.maxTokens).toBeGreaterThan(0)
    expect(events.filter((event) => event.type === 'chunk').map((event) => (event as any).text)).toEqual(['local ', 'edit'])
    expect(events[events.length - 1]).toMatchObject({ type: 'done', text: 'local edit' })
  })

  it('caps oversized selection and context before sending', async () => {
    const fetchImpl = sseFetch(['ok'])
    const { sender, events } = makeSender()
    const svc = service({ fetchImpl: fetchImpl as any })
    svc.start({
      ...request,
      selection: `${'S'.repeat(SELECTION_EDIT_MAX_SELECTION_CHARS)}TAIL-SELECTION`,
      before: `HEAD-BEFORE-${'B'.repeat(3000)}`,
      after: `${'A'.repeat(3000)}-TAIL-AFTER`,
      instruction: `  ${'I'.repeat(2500)}  `,
    }, sender)
    await waitFor(() => events.some((event) => event.type === 'done'))
    const body = JSON.parse((fetchImpl.mock.calls[0] as any[])[1].body)
    const content: string = body.messages[1].content
    expect(content).not.toContain('TAIL-SELECTION')
    expect(content).not.toContain('HEAD-BEFORE')
    expect(content).not.toContain('TAIL-AFTER')
    expect(content).toContain('B'.repeat(1500))
    expect(content).toContain('A'.repeat(1500))
    expect(content.length).toBeLessThan(25000)
  })
})
