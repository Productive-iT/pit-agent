import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInlineCompletionsSource } from './inlineCompletionsProvider'
import type { InlineCompletionRequest, InlineCompletionResult, InlineSettingsLike } from './inlineSuggestions'

const localSettings = (over: Partial<InlineSettingsLike> = {}): InlineSettingsLike => ({
  inlineSuggestionsEnabled: true,
  inlineSuggestionsAllowRemote: false,
  activeProvider: 'ollama',
  providers: [{ id: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKey: 'ollama', model: 'qwen2.5-coder:7b' }],
  ...over,
})

const remoteSettings = (over: Partial<InlineSettingsLike> = {}): InlineSettingsLike => localSettings({
  activeProvider: 'groq',
  providers: [{ id: 'groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: '', hasKey: true, model: 'llama-3.3-70b-versatile' }],
  ...over,
})

function fakeModel(value: string, path = 'C:/workspace/a.ts', language = 'typescript') {
  return { getValue: () => value, getLanguageId: () => language, uri: { path } }
}

const position = (lineNumber: number, column: number) => ({ lineNumber, column })

afterEach(() => {
  vi.useRealTimers()
})

describe('inline completions source (#86)', () => {
  it('does not call the model when disabled, remote is not allowed, or the path is excluded', async () => {
    const complete = vi.fn(async (): Promise<InlineCompletionResult> => ({ text: 'ld()' }))
    const disabled = createInlineCompletionsSource({ getSettings: () => localSettings({ inlineSuggestionsEnabled: false }), complete, debounceMs: 0 })
    expect(await disabled.provideInlineCompletions(fakeModel('const a = 1'), position(1, 7))).toBeNull()

    const remoteBlocked = createInlineCompletionsSource({ getSettings: () => remoteSettings(), complete, debounceMs: 0 })
    expect(await remoteBlocked.provideInlineCompletions(fakeModel('const a = 1'), position(1, 7))).toBeNull()

    const remoteAllowed = createInlineCompletionsSource({ getSettings: () => remoteSettings({ inlineSuggestionsAllowRemote: true }), complete, debounceMs: 0 })
    expect((await remoteAllowed.provideInlineCompletions(fakeModel('const a = 1'), position(1, 7)))?.items[0].insertText).toBe('ld()')

    const excluded = createInlineCompletionsSource({ getSettings: () => localSettings(), complete, debounceMs: 0 })
    expect(await excluded.provideInlineCompletions(fakeModel('API_KEY=abc', 'C:/workspace/.env.local'), position(1, 9))).toBeNull()
    expect(await excluded.provideInlineCompletions(fakeModel('secret', 'C:/workspace/.ssh/id_rsa'), position(1, 4))).toBeNull()

    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('skips comments, empty lines, and empty completions', async () => {
    const complete = vi.fn(async (): Promise<InlineCompletionResult> => ({ text: '' }))
    const source = createInlineCompletionsSource({ getSettings: () => localSettings(), complete, debounceMs: 0 })
    expect(await source.provideInlineCompletions(fakeModel('// comment here'), position(1, 10))).toBeNull()
    expect(await source.provideInlineCompletions(fakeModel('const a = 1\n'), position(2, 1))).toBeNull()
    expect(await source.provideInlineCompletions(fakeModel('const a = 1'), position(1, 7))).toBeNull()
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('caps prefix and suffix context before sending the request', async () => {
    const complete = vi.fn(async (_request: InlineCompletionRequest): Promise<InlineCompletionResult> => ({ text: 'x' }))
    const source = createInlineCompletionsSource({ getSettings: () => localSettings(), complete, debounceMs: 0, getPath: () => 'C:/workspace/a.ts' })
    const prefixText = 'a'.repeat(5000)
    const suffixText = 'b'.repeat(3000)
    await source.provideInlineCompletions(fakeModel(prefixText + suffixText), position(1, 5001))
    const request = complete.mock.calls[0][0] as InlineCompletionRequest
    expect(request.path).toBe('C:/workspace/a.ts')
    expect(request.language).toBe('typescript')
    expect(request.prefix).toHaveLength(4000)
    expect(request.suffix).toHaveLength(2000)
    expect(request.prefix).toBe('a'.repeat(4000))
    expect(request.suffix).toBe('b'.repeat(2000))
  })

  it('debounces typing and cancels the previous in-flight request by id', async () => {
    vi.useFakeTimers()
    const resolvers: Array<(result: InlineCompletionResult) => void> = []
    const complete = vi.fn((_request: InlineCompletionRequest) => new Promise<InlineCompletionResult>((resolve) => { resolvers.push(resolve) }))
    const cancel = vi.fn()
    const source = createInlineCompletionsSource({ getSettings: () => localSettings(), complete, cancel, debounceMs: 100 })
    const model = fakeModel('const a = 1')

    const first = source.provideInlineCompletions(model, position(1, 7))
    await vi.advanceTimersByTimeAsync(50)
    const second = source.provideInlineCompletions(model, position(1, 8))
    await vi.advanceTimersByTimeAsync(150)
    expect(complete).toHaveBeenCalledTimes(1)
    expect(await first).toBeNull()
    expect(cancel).not.toHaveBeenCalled()

    const secondRequestId = complete.mock.calls[0][0].requestId
    expect(secondRequestId).toBeTruthy()
    const third = source.provideInlineCompletions(model, position(1, 9))
    expect(cancel).toHaveBeenCalledWith(secondRequestId)
    resolvers[0]({ text: 'ld' })
    expect(await second).toBeNull()
    await vi.advanceTimersByTimeAsync(100)
    expect(complete).toHaveBeenCalledTimes(2)
    expect(complete.mock.calls[1][0].requestId).not.toBe(secondRequestId)
    resolvers[1]({ text: '```ts\nld()\n```' })
    const result = await third
    expect(result?.items[0].insertText).toBe('ld()')
    expect(result?.items[0].range).toEqual({ startLineNumber: 1, startColumn: 9, endLineNumber: 1, endColumn: 9 })
  })

  it('cancels an in-flight request when the editor cancels the token', async () => {
    vi.useFakeTimers()
    let resolveComplete: (result: InlineCompletionResult) => void = () => {}
    const complete = vi.fn((_request: InlineCompletionRequest) => new Promise<InlineCompletionResult>((resolve) => { resolveComplete = resolve }))
    const cancel = vi.fn()
    const source = createInlineCompletionsSource({ getSettings: () => localSettings(), complete, cancel, debounceMs: 100 })
    let cancelHandler: (() => void) | null = null
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: (callback: () => void) => { cancelHandler = callback; return { dispose: vi.fn() } },
    }
    const pending = source.provideInlineCompletions(fakeModel('const a = 1'), position(1, 7), undefined, token)
    await vi.advanceTimersByTimeAsync(100)
    expect(complete).toHaveBeenCalledTimes(1)
    const requestId = complete.mock.calls[0][0].requestId
    cancelHandler!()
    expect(cancel).toHaveBeenCalledWith(requestId)
    resolveComplete({ text: 'ld()' })
    expect(await pending).toBeNull()
  })

  it('returns null when the main process reports a cancelled request', async () => {
    const source = createInlineCompletionsSource({
      getSettings: () => localSettings(),
      complete: vi.fn(async () => ({ text: '', cancelled: true })),
      debounceMs: 0,
    })
    expect(await source.provideInlineCompletions(fakeModel('const a = 1'), position(1, 7))).toBeNull()
  })
})
