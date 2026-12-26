import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../store'
import { disposeAllEditorModels, getEditorModel } from '../lib/editorModels'
import { resetInlineCompletionsProviderForTests } from '../lib/monacoInlineCompletions'
import CodeEditor from './CodeEditor'
import CommandPalette from './CommandPalette'

const monacoState = vi.hoisted(() => {
  const editors: any[] = []
  const models = new Map<string, any>()
  const inlineProviders: Array<{ selector: string; provider: any }> = []
  const editorProps: any[] = []

  function lineOffsets(lines: string[]) {
    const offsets: number[] = []
    let offset = 0
    for (const line of lines) { offsets.push(offset); offset += line.length + 1 }
    return offsets
  }

  function makeModel(content: string, language: string, uri: any) {
    const model: any = {
      content,
      version: 1,
      editBatches: [] as any[][],
      stackBoundaries: 0,
      getValue: () => model.content,
      setValue: (value: string) => { model.content = value; model.version += 1 },
      getLanguageId: () => language,
      getAlternativeVersionId: () => model.version,
      isDisposed: () => false,
      dispose: () => {},
      getLineCount: () => model.content.split('\n').length,
      getLineMaxColumn: (line: number) => (model.content.split('\n')[line - 1]?.length ?? 0) + 1,
      getLineContent: (line: number) => model.content.split('\n')[line - 1] ?? '',
      getValueInRange: (range: any) => {
        const lines = model.content.split('\n')
        const offsets = lineOffsets(lines)
        const toOffset = (line: number, column: number) => (offsets[Math.min(Math.max(line - 1, 0), lines.length - 1)] ?? model.content.length) + (column - 1)
        return model.content.slice(toOffset(range.startLineNumber, range.startColumn), toOffset(range.endLineNumber, range.endColumn))
      },
      pushStackElement: vi.fn(() => { model.stackBoundaries += 1 }),
      pushEditOperations: vi.fn((_before: any, ops: any[]) => {
        let text = model.content
        for (const op of ops) {
          const lines = text.split('\n')
          const offsets = lineOffsets(lines)
          const toOffset = (line: number, column: number) => (offsets[Math.min(Math.max(line - 1, 0), lines.length - 1)] ?? text.length) + (column - 1)
          const start = toOffset(op.range.startLineNumber, op.range.startColumn)
          const end = toOffset(op.range.endLineNumber, op.range.endColumn)
          text = text.slice(0, start) + op.text + text.slice(end)
        }
        model.content = text
        model.version += 1
        model.editBatches.push(ops)
        return []
      }),
      uri,
    }
    return model
  }

  const api = {
    KeyCode: { F12: 1, F2: 2 },
    KeyMod: { CtrlCmd: 1, Shift: 2 },
    languages: {
      registerCompletionItemProvider: vi.fn(() => ({ dispose: vi.fn() })),
      registerInlineCompletionsProvider: vi.fn((selector: string, provider: any) => {
        inlineProviders.push({ selector, provider })
        return { dispose: vi.fn() }
      }),
      CompletionItemKind: { Text: 1 },
    },
    editor: {
      setModelLanguage: vi.fn(),
      getModel: (uri: any) => models.get(String(uri?.path)) ?? null,
      createModel: vi.fn((content: string, language: string, uri: any) => {
        const model = makeModel(content, language, uri)
        models.set(String(uri?.path), model)
        return model
      }),
    },
    Uri: { parse: (value: string) => ({ path: value }) },
  }

  return { editors, models, inlineProviders, editorProps, api }
})

vi.mock('../lib/monacoEditor', async () => {
  const React = await import('react')
  const FakeEditor = React.forwardRef(function FakeEditor(props: any, _ref: unknown) {
    monacoState.editorProps.push(props)
    React.useEffect(() => {
      const base: any = {
        currentModel: null as any,
        selection: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
        textFocused: false,
        getModel: () => base.currentModel,
        setModel: (model: any) => { base.currentModel = model },
        getSelection: () => base.selection,
        setSelection: (selection: any) => { base.selection = selection },
        getPosition: () => ({ lineNumber: base.selection.endLineNumber, column: base.selection.endColumn }),
        hasTextFocus: () => base.textFocused,
        focus: () => { base.textFocused = true },
        getScrolledVisiblePosition: () => ({ top: 40, left: 12 }),
        setPosition: vi.fn(),
        revealLineInCenter: vi.fn(),
        updateOptions: vi.fn(),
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
      base.__editor = editor
      monacoState.editors.push(base)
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
const CONTENT: Record<string, string> = {
  [A]: 'const a = 1\nconst b = 2\nconst c = 3',
  [B]: 'const b = 1',
}
const localProvider = { id: 'ollama', name: 'Ollama', apiKey: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5-coder:7b', freeTier: true }
const remoteProvider = { id: 'groq', name: 'Groq', apiKey: '', hasKey: true, baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', freeTier: true }

function Harness() {
  const editorSplit = useStore((state) => state.editorSplit)
  return (
    <>
      <CodeEditor pane="primary" />
      {editorSplit !== 'none' && <CodeEditor pane="secondary" />}
      <CommandPalette />
    </>
  )
}

function setupStore(over: Record<string, unknown> = {}) {
  useStore.setState({
    showCommandPalette: false,
    paletteMode: 'commands',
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
    recentFiles: [],
    allFiles: [A, B].map((path) => ({ name: path.split('/').pop()!, path, isDirectory: false })),
    settings: {
      ...useStore.getState().settings,
      activeProvider: 'ollama',
      providers: [localProvider, remoteProvider],
      autocompleteEnabled: false,
      inlineSuggestionsEnabled: false,
      inlineSuggestionsAllowRemote: false,
      selectionEditEnabled: false,
      selectionEditAllowRemote: false,
      ...over,
    },
  })
  const state = useStore.getState()
  state.ensureOpenTab(A, CONTENT[A])
  state.ensureOpenTab(B, CONTENT[B])
  state.setSelectedFile(A)
}

let streamListener: ((event: any) => void) | null = null

async function setupEditor(options: Record<string, unknown> = {}, split = false) {
  setupStore({ selectionEditEnabled: true, ...options })
  if (split) {
    act(() => {
      useStore.getState().splitEditor('horizontal')
      useStore.getState().setPaneFile('secondary', B)
    })
  }
  render(<Harness />)
  await waitFor(() => expect(monacoState.editors.length).toBe(split ? 2 : 1))
  return monacoState.editors
}

function selectRange(editorBase: any, range: any) {
  act(() => {
    editorBase.setSelection(range)
    editorBase.textFocused = true
  })
}

async function openBar(editorBase: any, paneLabel = 'Editor pane 1') {
  const region = screen.getByRole('region', { name: paneLabel })
  fireEvent.keyDown(within(region).getByLabelText('Fake Monaco'), { key: 'k', ctrlKey: true })
  return screen.findByTestId('selection-edit-bar')
}

async function submitInstruction(text: string) {
  const input = screen.getByLabelText('Selection edit instruction')
  fireEvent.change(input, { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  await waitFor(() => expect(window.api.aiSelectionEdit).toHaveBeenCalled())
  await act(async () => { await Promise.resolve() })
}

beforeEach(() => {
  disposeAllEditorModels()
  resetInlineCompletionsProviderForTests()
  monacoState.editors.length = 0
  monacoState.models.clear()
  monacoState.inlineProviders.length = 0
  monacoState.editorProps.length = 0
  streamListener = null
  vi.mocked(window.api.aiSelectionEdit).mockReset()
  vi.mocked(window.api.aiSelectionEdit).mockResolvedValue({ requestId: 'req-1' })
  vi.mocked(window.api.aiSelectionEditCancel).mockReset()
  vi.mocked(window.api.aiSelectionEditCancel).mockResolvedValue({ success: true })
  vi.mocked(window.api.onSelectionEditStream).mockReset()
  vi.mocked(window.api.onSelectionEditStream).mockImplementation((cb: any) => {
    streamListener = cb
    return () => { streamListener = null }
  })
  vi.mocked(window.api.readFile).mockImplementation(async (filePath: string) => ({ content: CONTENT[filePath] ?? '', path: filePath }))
  vi.mocked(window.api.writeFile).mockReset()
  vi.mocked(window.api.writeFile).mockResolvedValue({ success: true })
  vi.mocked(window.api.lspDiagnostics).mockReset()
  vi.mocked(window.api.lspDiagnostics).mockResolvedValue([])
})

describe('Ctrl+K selection edit with diff preview (#87)', () => {
  it('routes Ctrl+K to the palette when the feature is off and sends no IPC', async () => {
    const [editor] = await setupEditor({ selectionEditEnabled: false })
    selectRange(editor, { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 12 })
    fireEvent.keyDown(screen.getByLabelText('Fake Monaco'), { key: 'k', ctrlKey: true })
    expect(useStore.getState().showCommandPalette).toBe(true)
    expect(screen.queryByTestId('selection-edit-bar')).not.toBeInTheDocument()
    expect(window.api.aiSelectionEdit).not.toHaveBeenCalled()
  })

  it('routes Ctrl+K to the bar when editor-focused and enabled, and to the palette outside the editor', async () => {
    const [editor] = await setupEditor({ selectionEditEnabled: true })
    selectRange(editor, { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 12 })
    await openBar(editor)
    expect(useStore.getState().showCommandPalette).toBe(false)
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Close selection edit' }))
    expect(screen.queryByTestId('selection-edit-bar')).not.toBeInTheDocument()

    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
    expect(useStore.getState().showCommandPalette).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()
  })

  it('edits the current line without a selection and says so in the bar', async () => {
    const [editor] = await setupEditor({ selectionEditEnabled: true })
    selectRange(editor, { startLineNumber: 2, startColumn: 4, endLineNumber: 2, endColumn: 4 })
    const bar = await openBar(editor)
    expect(bar.textContent).toContain('No selection: editing current line (line 2)')
    await submitInstruction('make it uppercase')

    const payload = vi.mocked(window.api.aiSelectionEdit).mock.calls[0][0]
    expect(payload).toMatchObject({
      path: A,
      language: 'typescript',
      selection: 'const b = 2',
      before: 'const a = 1\n',
      after: '\nconst c = 3',
      instruction: 'make it uppercase',
    })
    expect(payload).not.toHaveProperty('apiKey')
  })

  it('streams a diff preview, accepts one hunk and rejects one, then applies one edit in one undo stop', async () => {
    const [editor] = await setupEditor({ selectionEditEnabled: true })
    selectRange(editor, { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 12 })
    await openBar(editor)
    await submitInstruction('rename a and c')

    act(() => { streamListener?.({ requestId: 'req-1', type: 'chunk', text: 'const alpha = 1\nconst b = 2\n' }) })
    await waitFor(() => expect(screen.getByTestId('selection-edit-diff').textContent).toContain('const alpha = 1'))
    expect(screen.getByText('Generating diff...')).toBeInTheDocument()

    act(() => { streamListener?.({ requestId: 'req-1', type: 'chunk', text: 'const gamma = 3' }) })
    act(() => { streamListener?.({ requestId: 'req-1', type: 'done', text: 'const alpha = 1\nconst b = 2\nconst gamma = 3' }) })
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Accept hunk' })).toHaveLength(2))

    fireEvent.click(screen.getAllByRole('button', { name: 'Accept hunk' })[0])
    expect(screen.getAllByRole('button', { name: 'Reject hunk' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Reject hunk' }))

    const expected = 'const alpha = 1\nconst b = 2\nconst c = 3'
    await waitFor(() => expect(screen.queryByTestId('selection-edit-bar')).not.toBeInTheDocument())
    const model = getEditorModel(A)!
    expect(model.getValue()).toBe(expected)
    const batches = (model as any).editBatches
    expect(batches).toHaveLength(1)
    expect(batches[0]).toHaveLength(1)
    expect(batches[0][0]).toMatchObject({
      text: expected,
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 12 },
    })
    expect((model as any).stackBoundaries).toBeGreaterThanOrEqual(2)
    expect(useStore.getState().openTabs[A].content).toBe(expected)
    expect(useStore.getState().fileDirty).toBe(true)
  })

  it('refuses to apply and shows "file changed, retry" when the file changes during generation', async () => {
    const [editor] = await setupEditor({ selectionEditEnabled: true })
    selectRange(editor, { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 12 })
    await openBar(editor)
    await submitInstruction('rename a')
    act(() => { streamListener?.({ requestId: 'req-1', type: 'done', text: 'const alpha = 1\nconst b = 2\nconst c = 3' }) })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept all' })).toBeInTheDocument())

    const model = getEditorModel(A)!
    act(() => {
      model.pushEditOperations([], [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 6 }, text: 'let' }], () => null)
    })
    const changesBefore = (model as any).editBatches.length
    fireEvent.click(screen.getByRole('button', { name: 'Accept all' }))

    expect((model as any).editBatches.length).toBe(changesBefore)
    expect(model.getValue()).toBe('let a = 1\nconst b = 2\nconst c = 3')
    expect(useStore.getState().openTabs[A].content).toBe(CONTENT[A])
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('file changed, retry')
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('cancels an in-flight generation on Escape and closes the bar', async () => {
    const [editor] = await setupEditor({ selectionEditEnabled: true })
    selectRange(editor, { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 12 })
    await openBar(editor)
    await submitInstruction('rename a')
    act(() => { streamListener?.({ requestId: 'req-1', type: 'chunk', text: 'const alpha = 1' }) })
    await waitFor(() => expect(screen.getByText('Generating diff...')).toBeInTheDocument())

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(window.api.aiSelectionEditCancel).toHaveBeenCalledWith('req-1')
    expect(screen.queryByTestId('selection-edit-bar')).not.toBeInTheDocument()
    expect(getEditorModel(A)!.getValue()).toBe(CONTENT[A])
  })

  it('blocks remote providers with the remote opt-in off and sends no IPC', async () => {
    const [editor] = await setupEditor({ selectionEditEnabled: true, selectionEditAllowRemote: false, activeProvider: 'groq' })
    selectRange(editor, { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 12 })
    await openBar(editor)
    const input = screen.getByLabelText('Selection edit instruction')
    fireEvent.change(input, { target: { value: 'rename a' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Remote providers are off')
    expect(window.api.aiSelectionEdit).not.toHaveBeenCalled()
  })

  it('replays stream events that arrive before the invoke reply resolves, in order', async () => {
    const [editor] = await setupEditor({ selectionEditEnabled: true })
    let resolveInvoke: ((value: { requestId: string }) => void) | null = null
    vi.mocked(window.api.aiSelectionEdit).mockImplementation(() => new Promise((resolve) => { resolveInvoke = resolve }))
    selectRange(editor, { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 12 })
    await openBar(editor)
    await submitInstruction('rename a and c')

    act(() => { streamListener?.({ requestId: 'req-late', type: 'chunk', text: 'const alpha = 1\n' }) })
    act(() => { streamListener?.({ requestId: 'req-late', type: 'chunk', text: 'const b = 2\nconst gamma = 3' }) })
    act(() => { streamListener?.({ requestId: 'req-late', type: 'done', text: 'const alpha = 1\nconst b = 2\nconst gamma = 3' }) })
    await act(async () => { resolveInvoke?.({ requestId: 'req-late' }) })

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Accept hunk' })).toHaveLength(2))
    const diff = screen.getByTestId('selection-edit-diff').textContent || ''
    expect(diff).toContain('const alpha = 1')
    expect(diff).toContain('const gamma = 3')
    expect(getEditorModel(A)!.getValue()).toBe(CONTENT[A])
  })

  it('leaves streaming for an excluded path done event that arrives before the invoke reply', async () => {
    const [editor] = await setupEditor({ selectionEditEnabled: true })
    let resolveInvoke: ((value: { requestId: string }) => void) | null = null
    vi.mocked(window.api.aiSelectionEdit).mockImplementation(() => new Promise((resolve) => { resolveInvoke = resolve }))
    selectRange(editor, { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 12 })
    await openBar(editor)
    await submitInstruction('rename a')
    expect(screen.getByText('Generating diff...')).toBeInTheDocument()

    act(() => { streamListener?.({ requestId: 'req-early', type: 'done', text: '' }) })
    await act(async () => { resolveInvoke?.({ requestId: 'req-early' }) })

    await waitFor(() => expect(screen.queryByTestId('selection-edit-bar')).not.toBeInTheDocument())
    expect(screen.queryByText('Generating diff...')).not.toBeInTheDocument()
    expect(getEditorModel(A)!.getValue()).toBe(CONTENT[A])
    expect(window.api.aiSelectionEditCancel).not.toHaveBeenCalled()
  })

  it('cancels exactly once and never applies when Escape closes the bar before the invoke reply', async () => {
    const [editor] = await setupEditor({ selectionEditEnabled: true })
    let resolveInvoke: ((value: { requestId: string }) => void) | null = null
    vi.mocked(window.api.aiSelectionEdit).mockImplementation(() => new Promise((resolve) => { resolveInvoke = resolve }))
    selectRange(editor, { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 12 })
    await openBar(editor)
    await submitInstruction('rename a')
    expect(screen.getByText('Generating diff...')).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('selection-edit-bar')).not.toBeInTheDocument()
    expect(window.api.aiSelectionEditCancel).not.toHaveBeenCalled()

    await act(async () => { resolveInvoke?.({ requestId: 'req-late' }) })
    await waitFor(() => expect(window.api.aiSelectionEditCancel).toHaveBeenCalledWith('req-late'))
    expect(window.api.aiSelectionEditCancel).toHaveBeenCalledTimes(1)

    act(() => { streamListener?.({ requestId: 'req-late', type: 'chunk', text: 'const alpha = 1' }) })
    act(() => { streamListener?.({ requestId: 'req-late', type: 'done', text: 'const alpha = 1\nconst b = 2\nconst c = 3' }) })
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByTestId('selection-edit-bar')).not.toBeInTheDocument()
    expect(getEditorModel(A)!.getValue()).toBe(CONTENT[A])
    expect(window.api.aiSelectionEditCancel).toHaveBeenCalledTimes(1)
  })

  it('works in pane 2 for the secondary pane file', async () => {
    const [, secondary] = await setupEditor({ selectionEditEnabled: true }, true)
    selectRange(secondary, { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 12 })
    const bar = await openBar(secondary, 'Editor pane 2')
    expect(within(screen.getByRole('region', { name: 'Editor pane 2' })).getByTestId('selection-edit-bar')).toBe(bar)
    await submitInstruction('rename b')
    expect(vi.mocked(window.api.aiSelectionEdit).mock.calls[0][0]).toMatchObject({ path: B, selection: 'const b = 1' })
    act(() => { streamListener?.({ requestId: 'req-1', type: 'done', text: 'const beta = 1' }) })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept all' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Accept all' }))
    await waitFor(() => expect(getEditorModel(B)!.getValue()).toBe('const beta = 1'))
    expect(getEditorModel(A)!.getValue()).toBe(CONTENT[A])
    expect(useStore.getState().openTabs[B].content).toBe('const beta = 1')
  })
})
