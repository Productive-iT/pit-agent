import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../store'
import { disposeAllEditorModels, getEditorModel } from '../lib/editorModels'
import { resetInlineCompletionsProviderForTests } from '../lib/monacoInlineCompletions'
import CodeEditor from './CodeEditor'

const monacoState = vi.hoisted(() => {
  const inlineProviders: Array<{ selector: string; provider: any }> = []
  const editorProps: any[] = []
  const updateOptionsCalls: any[] = []
  const registerCompletionItemProvider = vi.fn(() => ({ dispose: vi.fn() }))
  const registerInlineCompletionsProvider = vi.fn((selector: string, provider: any) => {
    inlineProviders.push({ selector, provider })
    return { dispose: vi.fn() }
  })
  const createModel = vi.fn((content: string, language: string, uri: any) => {
    const model: any = {
      content,
      disposed: false,
      getValue: () => model.content,
      setValue: (value: string) => { model.content = value },
      getLanguageId: () => language,
      getAlternativeVersionId: () => 1,
      isDisposed: () => model.disposed,
      dispose: () => { model.disposed = true },
      uri,
    }
    return model
  })
  const api = {
    KeyCode: { F12: 1, F2: 2 },
    KeyMod: { CtrlCmd: 1, Shift: 2 },
    languages: { registerCompletionItemProvider, registerInlineCompletionsProvider, CompletionItemKind: { Text: 1 } },
    editor: { setModelLanguage: vi.fn(), getModel: () => null, createModel },
    Uri: { parse: (value: string) => ({ path: value }) },
  }
  return { inlineProviders, editorProps, updateOptionsCalls, createModel, registerCompletionItemProvider, registerInlineCompletionsProvider, api }
})

vi.mock('../lib/monacoEditor', async () => {
  const React = await import('react')
  const FakeEditor = React.forwardRef(function FakeEditor(props: any, _ref: unknown) {
    monacoState.editorProps.push(props)
    React.useEffect(() => {
      const base: any = {
        currentModel: null,
        getModel: () => base.currentModel,
        setModel: (model: any) => { base.currentModel = model },
        getPosition: () => ({ lineNumber: 1, column: 8 }),
        setPosition: vi.fn(),
        revealLineInCenter: vi.fn(),
        focus: vi.fn(),
        updateOptions: (options: any) => { monacoState.updateOptionsCalls.push(options) },
        addAction: vi.fn(),
        getAction: () => ({ run: vi.fn() }),
      }
      const editor: any = new Proxy(base, {
        get(target, prop) {
          if (prop in target) return target[prop]
          if (typeof prop === 'string' && prop.startsWith('onDidChange')) return () => ({ dispose: vi.fn() })
          return undefined
        },
      })
      props.onMount?.(editor, monacoState.api)
      // eslint-disable-next-line react-hooks/exhaustive-deps -- test mock mounts the editor once (mirrors Monaco).
    }, [])
    return React.createElement('textarea', { 'aria-label': 'Fake Monaco', defaultValue: props.defaultValue || '' })
  })
  return {
    default: FakeEditor,
    ensureMonacoLanguage: vi.fn(async () => undefined),
  }
})

const A = 'C:/workspace/a.ts'
const B = 'C:/workspace/b.ts'
const CONTENT: Record<string, string> = { [A]: 'const a = 1\n', [B]: 'const b = 1\n' }
const localProvider = { id: 'ollama', name: 'Ollama', apiKey: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5-coder:7b', freeTier: true }

function SplitHarness() {
  const editorSplit = useStore((state) => state.editorSplit)
  return (
    <>
      <CodeEditor pane="primary" />
      {editorSplit !== 'none' && <CodeEditor pane="secondary" />}
    </>
  )
}

function setupStore(over: Record<string, unknown> = {}) {
  useStore.setState({
    workspacePath: 'C:/workspace',
    selectedFile: null,
    openFiles: [],
    openTabs: {},
    fileContent: '',
    fileDirty: false,
    dirtyFiles: [],
    fileEditHistory: [],
    editorSplit: 'none',
    paneFiles: { primary: null, secondary: null },
    activePane: 'primary',
    allFiles: [A, B].map((path) => ({ name: path.split('/').pop()!, path, isDirectory: false })),
    settings: {
      ...useStore.getState().settings,
      activeProvider: 'ollama',
      providers: [localProvider],
      autocompleteEnabled: false,
      inlineSuggestionsEnabled: false,
      inlineSuggestionsAllowRemote: false,
      ...over,
    },
  })
  const state = useStore.getState()
  state.ensureOpenTab(A, CONTENT[A])
  state.ensureOpenTab(B, CONTENT[B])
  state.setSelectedFile(A)
}

beforeEach(() => {
  disposeAllEditorModels()
  resetInlineCompletionsProviderForTests()
  monacoState.inlineProviders.length = 0
  monacoState.editorProps.length = 0
  monacoState.updateOptionsCalls.length = 0
  monacoState.registerCompletionItemProvider.mockClear()
  monacoState.registerInlineCompletionsProvider.mockClear()
  vi.mocked(window.api.aiInlineComplete).mockReset()
  vi.mocked(window.api.aiInlineComplete).mockResolvedValue({ text: '' })
  vi.mocked(window.api.aiInlineCancel).mockReset()
  vi.mocked(window.api.aiInlineCancel).mockResolvedValue({ success: true })
  vi.mocked(window.api.readFile).mockImplementation(async (filePath: string) => ({ content: CONTENT[filePath] ?? '', path: filePath }))
  vi.mocked(window.api.writeFile).mockReset()
  vi.mocked(window.api.writeFile).mockResolvedValue({ success: true })
  vi.mocked(window.api.lspDiagnostics).mockReset()
  vi.mocked(window.api.lspDiagnostics).mockResolvedValue([])
})

describe('inline ghost-text completions in the editor (#86)', () => {
  it('stays off by default and registers one wildcard provider for both split panes', async () => {
    setupStore({ inlineSuggestionsEnabled: false })
    act(() => {
      useStore.getState().splitEditor('horizontal')
      useStore.getState().setPaneFile('secondary', B)
    })
    render(<SplitHarness />)
    await waitFor(() => expect(monacoState.editorProps.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(monacoState.inlineProviders.length).toBe(1))

    expect(monacoState.inlineProviders[0].selector).toBe('*')
    expect(monacoState.registerInlineCompletionsProvider).toHaveBeenCalledTimes(1)
    expect(monacoState.registerCompletionItemProvider).toHaveBeenCalledTimes(1)
    expect(monacoState.editorProps.every((props) => props.options.inlineSuggest.enabled === false)).toBe(true)
    expect(monacoState.updateOptionsCalls.some((options) => options.inlineSuggest?.enabled === true)).toBe(false)

    const provider = monacoState.inlineProviders[0].provider
    const model = getEditorModel(A)!
    const result = await provider.provideInlineCompletions(model, { lineNumber: 1, column: 8 })
    expect(result).toBeNull()
    expect(window.api.aiInlineComplete).not.toHaveBeenCalled()
  })

  it('enables ghost text in both panes and requests completions for the secondary pane file', async () => {
    setupStore({ inlineSuggestionsEnabled: true })
    act(() => {
      useStore.getState().splitEditor('horizontal')
      useStore.getState().setPaneFile('secondary', B)
    })
    vi.mocked(window.api.aiInlineComplete).mockResolvedValue({ text: 'ld()' })
    render(<SplitHarness />)
    await waitFor(() => expect(monacoState.editorProps.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(monacoState.inlineProviders.length).toBe(1))

    expect(monacoState.editorProps.every((props) => props.options.inlineSuggest.enabled === true)).toBe(true)
    expect(monacoState.registerInlineCompletionsProvider).toHaveBeenCalledTimes(1)
    expect(monacoState.registerCompletionItemProvider).toHaveBeenCalledTimes(1)

    const provider = monacoState.inlineProviders[0].provider
    const modelB = getEditorModel(B)!
    vi.useFakeTimers()
    try {
      const pending = provider.provideInlineCompletions(
        modelB,
        { lineNumber: 1, column: 8 },
        { triggerKind: 0 },
        { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: vi.fn() }) }
      )
      await vi.advanceTimersByTimeAsync(400)
      const result = await pending
      expect(result?.items[0].insertText).toBe('ld()')
      expect(result?.items[0].range).toEqual({ startLineNumber: 1, startColumn: 8, endLineNumber: 1, endColumn: 8 })
    } finally {
      vi.useRealTimers()
    }
    expect(window.api.aiInlineComplete).toHaveBeenCalledWith(expect.objectContaining({
      path: B,
      language: 'typescript',
      prefix: 'const b',
      suffix: ' = 1\n',
    }))
    expect(window.api.aiInlineCancel).not.toHaveBeenCalled()

    act(() => {
      useStore.setState({ settings: { ...useStore.getState().settings, inlineSuggestionsEnabled: false } })
    })
    await waitFor(() => expect(monacoState.updateOptionsCalls.some((options) => options.inlineSuggest?.enabled === false)).toBe(true))
    act(() => {
      useStore.setState({ settings: { ...useStore.getState().settings, inlineSuggestionsEnabled: true } })
    })
    await waitFor(() => expect(monacoState.updateOptionsCalls.filter((options) => options.inlineSuggest?.enabled === true).length).toBeGreaterThanOrEqual(1))
  })
})
