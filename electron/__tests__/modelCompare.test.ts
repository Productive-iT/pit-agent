// @vitest-environment node
/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
import { describe, it, expect, vi } from 'vitest'
import { MAX_COMPARE_MODELS, type CompareStreamEvent } from '../../src/lib/modelCompare'
import { COMPARE_STREAM_CHANNEL, createModelCompareService, type CompareSender } from '../modelCompare'

const localProviders = [
  { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'ollama', model: 'alpha' },
  { id: 'lmstudio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'lm-studio', model: 'beta' },
  { id: 'llamacpp', name: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080/v1', apiKey: 'llama-cpp', model: 'gamma' },
]
const remoteProvider = { id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: '', hasKey: true, model: 'remote-one' }

function settings(over: Record<string, unknown> = {}) {
  return {
    modelCompareEnabled: true,
    activeProvider: 'ollama',
    providers: [...localProviders, remoteProvider],
    ...over,
  }
}

const request = (models: Array<{ providerId: string; model: string }>, extra: Record<string, unknown> = {}) => ({
  prompt: 'Compare this prompt',
  models,
  conversationId: 'session-compare',
  context: 'ATTACHED-CONTEXT-MARKER from @file',
  history: [{ role: 'user' as const, content: 'Earlier question' }],
  ...extra,
})

function sseResponse(chunks: string[]) {
  const encoder = new TextEncoder()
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
}

function hangingResponse(signal: AbortSignal) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal.addEventListener('abort', () => {
        try { controller.error(Object.assign(new Error('Aborted'), { name: 'AbortError' })) } catch { /* already closed */ }
      })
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
}

type ModelBehavior = string[] | { status: number; body?: string } | 'hang'

function fakeFetch(behavior: Record<string, ModelBehavior>) {
  const calls: Array<{ url: string; model: string; body: any; signal: AbortSignal }> = []
  const impl = vi.fn(async (url: string, init: any) => {
    const body = JSON.parse(String(init.body || '{}'))
    calls.push({ url, model: body.model, body, signal: init.signal })
    const spec = behavior[body.model] ?? ['ok']
    if (spec === 'hang') return hangingResponse(init.signal)
    if (!Array.isArray(spec)) {
      return { ok: false, status: spec.status, headers: { get: () => 'text/plain' }, text: async () => spec.body || 'server error', json: async () => ({}), body: null } as any
    }
    return sseResponse(spec)
  })
  return { impl: impl as unknown as typeof fetch, calls }
}

function makeSender(id = 1) {
  const events: Array<{ channel: string } & CompareStreamEvent> = []
  const sender: CompareSender = { id, send: (channel, event) => { events.push({ channel, ...event } as any) } }
  return { sender, events }
}

let counter = 0
function service(over: Partial<Parameters<typeof createModelCompareService>[0]> = {}) {
  counter = 0
  return createModelCompareService({
    loadSettings: async () => settings(),
    resolveApiKey: async (_id, key) => key || 'stored-secret-key-1234',
    fetchImpl: fakeFetch({ alpha: ['A1', 'A2'], beta: ['B1'], gamma: ['G1'] }).impl,
    randomId: () => `cmp-${++counter}`,
    ...over,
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

const terminalFor = (events: Array<{ channel: string } & CompareStreamEvent>, index: number) =>
  events.find((event) => event.streamIndex === index && (event.type === 'done' || event.type === 'error' || event.type === 'cancelled'))

describe('main-process model compare service (#91)', () => {
  it('refuses to start while the setting is off and sends no request', async () => {
    const fetcher = fakeFetch({ alpha: ['A1'], beta: ['B1'] })
    const svc = service({ loadSettings: async () => settings({ modelCompareEnabled: false }), fetchImpl: fetcher.impl })
    const { sender, events } = makeSender()
    const result = await svc.start(request([{ providerId: 'ollama', model: 'alpha' }, { providerId: 'lmstudio', model: 'beta' }]), sender)
    expect(result).toMatchObject({ code: 'COMPARE_DISABLED' })
    expect(fetcher.calls).toHaveLength(0)
    expect(events).toHaveLength(0)
  })

  it('fans out in parallel to 3 providers with the same mention context and scopes events to the sender', async () => {
    const fetcher = fakeFetch({ alpha: ['A1', 'A2'], beta: ['B1', 'B2'], gamma: ['G1'] })
    const svc = service({ fetchImpl: fetcher.impl })
    const { sender, events } = makeSender(1)
    const other = makeSender(2)
    const result = await svc.start(request([
      { providerId: 'ollama', model: 'alpha' },
      { providerId: 'lmstudio', model: 'beta' },
      { providerId: 'llamacpp', model: 'gamma' },
    ]), sender)
    expect('compareId' in result).toBe(true)
    if (!('compareId' in result)) return
    expect(result.compareId).toBe('cmp-1')
    expect(result.streams.map((stream) => stream.model)).toEqual(['alpha', 'beta', 'gamma'])
    expect(result.streams.every((stream) => stream.local)).toBe(true)

    await waitFor(() => [0, 1, 2].every((index) => !!terminalFor(events, index)))
    expect(other.events).toHaveLength(0)
    expect(events.every((event) => event.channel === COMPARE_STREAM_CHANNEL && event.compareId === 'cmp-1')).toBe(true)
    expect(events.filter((event) => event.streamIndex === 0 && event.type === 'chunk').map((event) => (event as any).text)).toEqual(['A1', 'A2'])
    expect(terminalFor(events, 0)).toMatchObject({ type: 'done', providerId: 'ollama', model: 'alpha', text: 'A1A2' })
    expect(terminalFor(events, 1)).toMatchObject({ type: 'done', text: 'B1B2' })
    expect(terminalFor(events, 2)).toMatchObject({ type: 'done', text: 'G1' })
    const done = terminalFor(events, 0) as any
    expect(done.inputTokens).toBeGreaterThan(0)
    expect(done.outputTokens).toBeGreaterThan(0)
    expect(typeof done.totalMs).toBe('number')

    // Fan-out is parallel: every request carries the same prompt, history, and attached mention context.
    expect(fetcher.calls).toHaveLength(3)
    expect(new Set(fetcher.calls.map((call) => call.url)).size).toBe(3)
    for (const call of fetcher.calls) {
      const user = call.body.messages.find((message: any) => message.role === 'user' && message.content.includes('Compare this prompt'))
      expect(user.content).toContain('ATTACHED-CONTEXT-MARKER')
      expect(call.body.messages.some((message: any) => message.content === 'Earlier question')).toBe(true)
      expect(call.body.stream).toBe(true)
    }
  })

  it('caps the fan-out at 3 models even when more are requested', async () => {
    const fourth = { id: 'custom', name: 'Custom', baseUrl: 'http://127.0.0.1:9999/v1', apiKey: 'custom-key', model: 'delta' }
    const fetcher = fakeFetch({ alpha: ['A'], beta: ['B'], gamma: ['C'], delta: ['D'] })
    const svc = service({
      loadSettings: async () => settings({ providers: [...localProviders, remoteProvider, fourth] }),
      fetchImpl: fetcher.impl,
    })
    const { sender, events } = makeSender()
    const result = await svc.start(request([
      { providerId: 'ollama', model: 'alpha' },
      { providerId: 'lmstudio', model: 'beta' },
      { providerId: 'llamacpp', model: 'gamma' },
      { providerId: 'custom', model: 'delta' },
    ]), sender)
    expect('compareId' in result).toBe(true)
    if (!('compareId' in result)) return
    expect(result.streams).toHaveLength(MAX_COMPARE_MODELS)
    await waitFor(() => [0, 1, 2].every((index) => !!terminalFor(events, index)))
    expect(fetcher.calls.map((call) => call.model).sort()).toEqual(['alpha', 'beta', 'gamma'])
  })

  it('keeps going when one model fails', async () => {
    const fetcher = fakeFetch({ alpha: ['A1'], beta: { status: 500, body: 'beta exploded' }, gamma: ['G1'] })
    const svc = service({ fetchImpl: fetcher.impl })
    const { sender, events } = makeSender()
    await svc.start(request([
      { providerId: 'ollama', model: 'alpha' },
      { providerId: 'lmstudio', model: 'beta' },
      { providerId: 'llamacpp', model: 'gamma' },
    ]), sender)
    await waitFor(() => [0, 1, 2].every((index) => !!terminalFor(events, index)))
    expect(terminalFor(events, 0)).toMatchObject({ type: 'done', text: 'A1' })
    expect(terminalFor(events, 1)).toMatchObject({ type: 'error' })
    expect(String((terminalFor(events, 1) as any).error)).toContain('API error (500)')
    expect(terminalFor(events, 2)).toMatchObject({ type: 'done', text: 'G1' })
  })

  it('aborts every stream on cancel, and only for the sender that owns the compare', async () => {
    const fetcher = fakeFetch({ alpha: 'hang', beta: 'hang', gamma: 'hang' })
    const svc = service({ fetchImpl: fetcher.impl })
    const { sender, events } = makeSender(1)
    const other = makeSender(2)
    const result = await svc.start(request([
      { providerId: 'ollama', model: 'alpha' },
      { providerId: 'lmstudio', model: 'beta' },
      { providerId: 'llamacpp', model: 'gamma' },
    ]), sender)
    expect('compareId' in result).toBe(true)
    if (!('compareId' in result)) return
    await waitFor(() => fetcher.calls.length === 3)
    expect(svc.activeCount()).toBe(1)
    expect(svc.cancel(result.compareId, other.sender.id)).toBe(false)
    expect(fetcher.calls.every((call) => !call.signal.aborted)).toBe(true)

    expect(svc.cancel(result.compareId, sender.id)).toBe(true)
    await waitFor(() => [0, 1, 2].every((index) => !!terminalFor(events, index)))
    expect(fetcher.calls.every((call) => call.signal.aborted)).toBe(true)
    expect([0, 1, 2].every((index) => terminalFor(events, index)?.type === 'cancelled')).toBe(true)
    expect(svc.activeCount()).toBe(0)
    expect(other.events).toHaveLength(0)
  })

  it('cancelPane aborts only the chosen pane, validates the index, and the other panes still finish', async () => {
    const encoder = new TextEncoder()
    const gates: Array<() => void> = []
    const calls: Array<{ model: string; signal: AbortSignal }> = []
    const impl = vi.fn(async (_url: string, init: any) => {
      const body = JSON.parse(String(init.body || '{}'))
      calls.push({ model: body.model, signal: init.signal })
      let closed = false
      const bodyStream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (text: string) => {
            if (!closed) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`))
          }
          send(`${body.model}-part `)
          gates.push(() => {
            if (closed) return
            closed = true
            controller.enqueue(encoder.encode('data: [DONE]\n\n'))
            controller.close()
          })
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
    const svc = service({ fetchImpl: impl as unknown as typeof fetch })
    const { sender, events } = makeSender(1)
    const other = makeSender(2)
    const result = await svc.start(request([
      { providerId: 'ollama', model: 'alpha' },
      { providerId: 'lmstudio', model: 'beta' },
      { providerId: 'llamacpp', model: 'gamma' },
    ]), sender)
    expect('compareId' in result).toBe(true)
    if (!('compareId' in result)) return
    await waitFor(() => calls.length === 3 && gates.length === 3 && events.filter((event) => event.type === 'chunk').length === 3)

    // Invalid index forms and other senders never abort anything.
    expect(svc.cancelPane(result.compareId, 1.5, sender.id)).toBe(false)
    expect(svc.cancelPane(result.compareId, -1, sender.id)).toBe(false)
    expect(svc.cancelPane(result.compareId, 3, sender.id)).toBe(false)
    expect(svc.cancelPane(result.compareId, 0, other.sender.id)).toBe(false)
    expect(svc.cancelPane('missing-compare', 0, sender.id)).toBe(false)
    expect(calls.every((call) => !call.signal.aborted)).toBe(true)

    expect(svc.cancelPane(result.compareId, 1, sender.id)).toBe(true)
    await waitFor(() => terminalFor(events, 1)?.type === 'cancelled')
    expect(calls[1].signal.aborted).toBe(true)
    expect(calls.filter((call) => call.signal.aborted)).toHaveLength(1)
    expect(terminalFor(events, 1)).toMatchObject({ type: 'cancelled', text: 'beta-part ' })
    expect(svc.activeCount()).toBe(1)
    expect(svc.cancelPane(result.compareId, 1, sender.id)).toBe(false)

    gates[0]()
    gates[2]()
    await waitFor(() => terminalFor(events, 0)?.type === 'done' && terminalFor(events, 2)?.type === 'done')
    expect(terminalFor(events, 0)).toMatchObject({ type: 'done', text: 'alpha-part ' })
    expect(terminalFor(events, 2)).toMatchObject({ type: 'done', text: 'gamma-part ' })
    expect([0, 1, 2].every((index) => events.some((event) => event.streamIndex === index))).toBe(true)
    expect(other.events).toHaveLength(0)
    await waitFor(() => svc.activeCount() === 0)
  })

  it('times out a stalled stream per stream without stopping the others', async () => {
    const fetcher = fakeFetch({ alpha: 'hang', beta: ['B1'] })
    const svc = service({ fetchImpl: fetcher.impl, timeoutMs: 40 })
    const { sender, events } = makeSender()
    await svc.start(request([{ providerId: 'ollama', model: 'alpha' }, { providerId: 'lmstudio', model: 'beta' }]), sender)
    await waitFor(() => [0, 1].every((index) => !!terminalFor(events, index)))
    expect(terminalFor(events, 0)).toMatchObject({ type: 'error' })
    expect(String((terminalFor(events, 0) as any).error)).toContain('timed out')
    expect(terminalFor(events, 1)).toMatchObject({ type: 'done', text: 'B1' })
  })

  it('requires confirmation before any request when a selected model is remote', async () => {
    const fetcher = fakeFetch({ alpha: ['A1'], 'remote-one': ['R1'] })
    const svc = service({ fetchImpl: fetcher.impl })
    const { sender, events } = makeSender()
    const models = [{ providerId: 'ollama', model: 'alpha' }, { providerId: 'groq', model: 'remote-one' }]

    const blocked = await svc.start(request(models), sender)
    expect(blocked).toMatchObject({ code: 'REMOTE_CONFIRM_REQUIRED' })
    expect(fetcher.calls).toHaveLength(0)
    expect(events).toHaveLength(0)

    const confirmed = await svc.start(request(models, { confirmedRemote: true }), sender)
    expect('compareId' in confirmed).toBe(true)
    await waitFor(() => !!(terminalFor(events, 0) && terminalFor(events, 1)))
    expect(fetcher.calls.map((call) => call.model).sort()).toEqual(['alpha', 'remote-one'])
    const remoteCall = fetcher.calls.find((call) => call.model === 'remote-one')!
    expect(remoteCall.url).toBe('https://api.groq.com/openai/v1/chat/completions')
    expect(JSON.parse(String((remoteCall as any).body ? JSON.stringify(remoteCall.body) : '{}'))).toBeTruthy()
    expect(terminalFor(events, 1)).toMatchObject({ type: 'done', text: 'R1' })
  })

  it('runs local-only compares without confirmation and uses the built-in local chat for pit_local', async () => {
    const fetcher = fakeFetch({ alpha: ['A1'] })
    const chatLocal = vi.fn(async (_prompt: string, options?: any) => {
      options?.onChunk?.('LOCAL')
      return 'LOCAL'
    })
    const svc = service({
      loadSettings: async () => settings({
        providers: [...localProviders, { id: 'pit_local', name: 'PIT Local', baseUrl: 'builtin://local', apiKey: 'pit-local', model: 'built-in-local' }],
      }),
      fetchImpl: fetcher.impl,
      chatLocal,
    })
    const { sender, events } = makeSender()
    const result = await svc.start(request([{ providerId: 'ollama', model: 'alpha' }, { providerId: 'pit_local', model: 'built-in-local' }]), sender)
    expect('compareId' in result).toBe(true)
    await waitFor(() => !!(terminalFor(events, 0) && terminalFor(events, 1)))
    expect(fetcher.calls.map((call) => call.model)).toEqual(['alpha'])
    expect(chatLocal).toHaveBeenCalledTimes(1)
    expect(terminalFor(events, 1)).toMatchObject({ type: 'done', text: 'LOCAL' })
    expect(events.find((event) => event.streamIndex === 0 && event.type === 'chunk')).toMatchObject({ text: 'A1' })
  })
})
