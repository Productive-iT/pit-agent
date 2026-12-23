import { describe, expect, it, vi } from 'vitest'
import { createInlineCompletionService } from '../inlineCompletion'
import { normalizeAdvancedSettings } from '../../src/lib/advancedSettings'
import type { InlineSettingsLike } from '../../src/lib/inlineSuggestions'

const localProvider = { id: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKey: 'ollama', model: 'qwen2.5-coder:7b' }
const remoteProvider = { id: 'groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: '', hasKey: true, model: 'llama-3.3-70b-versatile' }
const anthropicProvider = { id: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: '', hasKey: true, model: 'small-fast-model' }

function settings(over: Partial<InlineSettingsLike> = {}): InlineSettingsLike {
  return {
    inlineSuggestionsEnabled: true,
    inlineSuggestionsAllowRemote: false,
    activeProvider: 'ollama',
    providers: [localProvider, remoteProvider, anthropicProvider],
    ...over,
  }
}

function okFetch(content: string) {
  return vi.fn(async (_url: string, _init?: any) => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content } }] }),
    text: async () => '',
  }) as any)
}

const request = {
  requestId: 'req-1',
  path: 'C:/workspace/src/app.ts',
  language: 'typescript',
  prefix: 'const total = ',
  suffix: '0',
}

function service(over: Partial<Parameters<typeof createInlineCompletionService>[0]> = {}) {
  return createInlineCompletionService({
    loadSettings: async () => settings(),
    resolveApiKey: async (_id, key) => key || 'stored-secret-key-1234',
    fetchImpl: okFetch('total + 1') as any,
    ...over,
  })
}

describe('main-process inline completion service (#86)', () => {
  it('is off by default in normalized settings', () => {
    const parsed = normalizeAdvancedSettings()
    expect(parsed.inlineSuggestionsEnabled).toBe(false)
    expect(parsed.inlineSuggestionsAllowRemote).toBe(false)
  })

  it('does nothing while disabled and sends local requests only when enabled', async () => {
    const fetchImpl = okFetch('total + 1')
    const disabled = service({ loadSettings: async () => settings({ inlineSuggestionsEnabled: false }), fetchImpl: fetchImpl as any })
    expect(await disabled.complete(request)).toEqual({ text: '' })
    expect(fetchImpl).not.toHaveBeenCalled()

    const enabled = service({ fetchImpl: fetchImpl as any })
    const result = await enabled.complete(request)
    expect(result.text).toBe('total + 1')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0] as any[]
    expect(url).toBe('http://localhost:11434/v1/chat/completions')
    const body = JSON.parse(init.body)
    expect(body.model).toBe('qwen2.5-coder:7b')
    expect(body.max_tokens).toBeLessThanOrEqual(128)
    expect(body.stream).toBe(false)
    expect(body.messages[1].content).toContain('const total = ')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('requires the separate opt-in before a non-local provider receives editor context', async () => {
    const fetchImpl = okFetch('total + 1')
    const blocked = service({ loadSettings: async () => settings({ activeProvider: 'groq' }), fetchImpl: fetchImpl as any })
    expect(await blocked.complete(request)).toEqual({ text: '' })
    expect(fetchImpl).not.toHaveBeenCalled()

    const allowed = service({ loadSettings: async () => settings({ activeProvider: 'groq', inlineSuggestionsAllowRemote: true }), fetchImpl: fetchImpl as any })
    expect((await allowed.complete(request)).text).toBe('total + 1')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.groq.com/openai/v1/chat/completions')
  })

  it('supports Anthropic and the built-in local model as local paths', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: any) => ({
      ok: true,
      status: 200,
      json: async () => ({ content: [{ text: 'total + 2' }] }),
      text: async () => '',
    }) as any)
    const anthropic = service({ loadSettings: async () => settings({ activeProvider: 'anthropic', inlineSuggestionsAllowRemote: true }), fetchImpl: fetchImpl as any })
    expect((await anthropic.complete(request)).text).toBe('total + 2')
    const [url, init] = fetchImpl.mock.calls[0] as any[]
    expect(url).toBe('https://api.anthropic.com/v1/messages')
    expect(init.headers['x-api-key']).toBe('stored-secret-key-1234')
    expect(JSON.parse(init.body).max_tokens).toBeLessThanOrEqual(128)

    const chatLocal = vi.fn(async (_prompt: string, _options?: { signal?: AbortSignal; maxTokens?: number }) => 'total + 3')
    const local = service({
      loadSettings: async () => settings({ activeProvider: 'pit_local', providers: [{ id: 'pit_local', model: 'built-in-local' }] }),
      chatLocal,
      fetchImpl: fetchImpl as any,
    })
    expect((await local.complete(request)).text).toBe('total + 3')
    expect(chatLocal).toHaveBeenCalledTimes(1)
    expect(chatLocal).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ signal: expect.any(AbortSignal), maxTokens: 96 }))
  })

  it('applies the timeout to the built-in local model and passes signal and token cap', async () => {
    const chatLocal = vi.fn((_prompt: string, options?: { signal?: AbortSignal; maxTokens?: number }) => new Promise<string>((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    }))
    const svc = service({
      loadSettings: async () => settings({ activeProvider: 'pit_local', providers: [{ id: 'pit_local', model: 'built-in-local' }] }),
      chatLocal,
      timeoutMs: 20,
    })
    expect(await svc.complete(request)).toEqual({ text: '', error: 'timeout' })
    expect(chatLocal).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ maxTokens: 96 }))
    const passedSignal = chatLocal.mock.calls[0][1]?.signal
    expect(passedSignal?.aborted).toBe(true)
  })

  it('blocks LAN and public base URLs for built-in local IDs until the remote opt-in', async () => {
    const fetchImpl = okFetch('total + 1')
    for (const baseUrl of ['http://192.168.1.5:11434/v1', 'https://x.example.com/v1']) {
      for (const id of ['ollama', 'lmstudio', 'llamacpp']) {
        const provider = { id, baseUrl, apiKey: id, model: 'm' }
        const blocked = service({
          loadSettings: async () => settings({ activeProvider: id, providers: [provider] }),
          fetchImpl: fetchImpl as any,
        })
        expect(await blocked.complete(request)).toEqual({ text: '' })
        const allowed = service({
          loadSettings: async () => settings({ activeProvider: id, providers: [provider], inlineSuggestionsAllowRemote: true }),
          fetchImpl: fetchImpl as any,
        })
        expect((await allowed.complete(request)).text).toBe('total + 1')
      }
    }
    const loopbackRange = service({
      loadSettings: async () => settings({ activeProvider: 'lmstudio', providers: [{ id: 'lmstudio', baseUrl: 'http://127.0.0.2:1234/v1', apiKey: 'lm-studio', model: 'm' }] }),
      fetchImpl: fetchImpl as any,
    })
    expect((await loopbackRange.complete(request)).text).toBe('total + 1')
  })

  it('never sends context for secret-like files or comments', async () => {
    const fetchImpl = okFetch('nope')
    const svc = service({ fetchImpl: fetchImpl as any })
    for (const path of ['C:/repo/.env', 'C:/repo/.env.local', 'C:/repo/.ssh/id_rsa', 'C:/repo/server.pem', 'C:/repo/credentials.json', 'C:/repo/secrets.txt']) {
      expect(await svc.complete({ ...request, path })).toEqual({ text: '' })
    }
    expect(await svc.complete({ ...request, prefix: '// note' })).toEqual({ text: '' })
    expect(await svc.complete({ ...request, prefix: '' })).toEqual({ text: '' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('caps prefix and suffix context before calling the provider', async () => {
    const fetchImpl = okFetch('x')
    const svc = service({ fetchImpl: fetchImpl as any })
    const prefix = `const start = 1;\n${'p'.repeat(6000)}`
    const suffix = `${'s'.repeat(4000)}\nconst end = 2;`
    await svc.complete({ ...request, prefix, suffix })
    const body = JSON.parse((fetchImpl.mock.calls[0] as any[])[1].body)
    const content: string = body.messages[1].content
    const before = content.split('<BEFORE_CURSOR>\n')[1].split('\n<AFTER_CURSOR>')[0]
    const after = content.split('<AFTER_CURSOR>\n')[1].split('\n<INSERT_COMPLETION>')[0]
    expect(before).toHaveLength(4000)
    expect(after).toHaveLength(2000)
    expect(content).not.toContain('const start = 1;')
    expect(content).not.toContain('const end = 2;')
  })

  it('cancels one request by id without touching other in-flight requests', async () => {
    const pending = new Map<string, { resolve: (value: any) => void; signal: AbortSignal }>()
    const fetchImpl = vi.fn((_url: string, init: any) => new Promise((resolve) => {
      pending.set(String(init.body), { resolve, signal: init.signal })
      init.signal.addEventListener('abort', () => resolve({ ok: false, status: 499, json: async () => ({}), text: async () => '' }))
      void resolve
    }))
    const svc = service({ fetchImpl: fetchImpl as any })
    const first = svc.complete({ ...request, requestId: 'req-1', prefix: 'const first = ' })
    const second = svc.complete({ ...request, requestId: 'req-2', prefix: 'const second = ' })
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))
    expect(svc.activeCount()).toBe(2)
    expect(svc.cancel('req-1')).toBe(true)
    expect(svc.cancel('req-1')).toBe(false)
    expect(svc.cancel('missing')).toBe(false)
    expect(await first).toEqual({ text: '', cancelled: true })
    expect(svc.activeCount()).toBe(1)
    const secondEntry = [...pending.values()].find((entry) => !entry.signal.aborted)!
    secondEntry.resolve({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '2' } }] }), text: async () => '' })
    expect((await second).text).toBe('2')
    expect(svc.activeCount()).toBe(0)
  })

  it('scopes request ids by sender so the same id from two windows does not cancel the other', async () => {
    const pending: Array<{ signal: AbortSignal; resolve: (value: any) => void }> = []
    const fetchImpl = vi.fn((_url: string, init: any) => new Promise((resolve) => {
      pending.push({ signal: init.signal, resolve })
      init.signal.addEventListener('abort', () => resolve({ ok: false, status: 499, json: async () => ({}), text: async () => '' }))
    }))
    const svc = service({ fetchImpl: fetchImpl as any })
    const first = svc.complete({ ...request, requestId: 'shared', prefix: 'const first = ' }, 1)
    const second = svc.complete({ ...request, requestId: 'shared', prefix: 'const second = ' }, 2)
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))
    expect(svc.activeCount()).toBe(2)
    expect(svc.cancel('shared', 1)).toBe(true)
    expect(await first).toEqual({ text: '', cancelled: true })
    expect(svc.activeCount()).toBe(1)
    const other = pending.find((entry) => !entry.signal.aborted)!
    expect(other).toBeTruthy()
    other.resolve({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '2' } }] }), text: async () => '' })
    expect((await second).text).toBe('2')
    expect(svc.activeCount()).toBe(0)
  })

  it('times out, cleans output, and redacts API keys from errors', async () => {
    const timeoutSvc = service({
      resolveApiKey: async () => 'stored-secret-key-1234',
      loadSettings: async () => settings({ activeProvider: 'groq', inlineSuggestionsAllowRemote: true }),
      timeoutMs: 20,
      fetchImpl: vi.fn((_url: string, init: any) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })) as any,
    })
    expect(await timeoutSvc.complete(request)).toEqual({ text: '', error: 'timeout' })

    const cleanSvc = service({ fetchImpl: okFetch('```ts\nconst total = total + 1\n```') as any })
    expect((await cleanSvc.complete({ ...request, prefix: 'const total' })).text).toBe(' = total + 1')

    const errorFetch = vi.fn(async (_url: string, _init?: any) => ({
      ok: false,
      status: 401,
      json: async () => ({}),
      text: async () => 'bad key stored-secret-key-1234',
    }) as any)
    const errorSvc = service({
      loadSettings: async () => settings({ activeProvider: 'groq', inlineSuggestionsAllowRemote: true }),
      resolveApiKey: async () => 'stored-secret-key-1234',
      fetchImpl: errorFetch as any,
    })
    const failed = await errorSvc.complete(request)
    expect(failed.text).toBe('')
    expect(failed.error).toContain('401')
    expect(failed.error).not.toContain('stored-secret-key-1234')
  })
})
