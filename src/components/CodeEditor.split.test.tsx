import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../store'
import { disposeAllEditorModels, getEditorModel } from '../lib/editorModels'
import CodeEditor from './CodeEditor'

const monacoState = vi.hoisted(() => {
  const created: Array<{ path: string; model: any }> = []
  const editors: any[] = []
  const createModel = vi.fn((content: string, language: string, uri: any) => {
    let altVersion = 1
    const undoStack: Array<{ content: string; altVersion: number }> = []
    const redoStack: Array<{ content: string; altVersion: number }> = []
    const model: any = {
      content,
      disposed: false,
      undoStack,
      redoStack,
      getValue: () => model.content,
      setValue: (value: string) => {
        if (value === model.content) return
        undoStack.push({ content: model.content, altVersion })
        redoStack.length = 0
        model.content = value
        altVersion += 1
      },
      undo: () => {
        const prior = undoStack.pop()
        if (!prior) return false
        redoStack.push({ content: model.content, altVersion })
        model.content = prior.content
        altVersion = prior.altVersion
        return true
      },
      redo: () => {
        const next = redoStack.pop()
        if (!next) return false
        undoStack.push({ content: model.content, altVersion })
        model.content = next.content
        altVersion = next.altVersion
        return true
      },
      getLanguageId: () => language,
      getAlternativeVersionId: () => altVersion,
      isDisposed: () => model.disposed,
      dispose: () => { model.disposed = true },
    }
    created.push({ path: String(uri?.path ?? uri), model })
    return model
  })
  const registerCompletionItemProvider = vi.fn(() => ({ dispose: vi.fn() }))
  const api = {
    KeyCode: { F12: 1, F2: 2 },
    KeyMod: { CtrlCmd: 1, Shift: 2 },
    languages: { registerCompletionItemProvider, CompletionItemKind: { Text: 1 } },
    editor: { setModelLanguage: vi.fn(), getModel: () => null, createModel },
    Uri: { parse: (value: string) => ({ path: value }) },
  }
  return { created, editors, createModel, registerCompletionItemProvider, api }
})

const disposeCalls = vi.hoisted(() => [] as Array<{ path: string; primary: string | null; secondary: string | null }>)

vi.mock('../lib/monacoEditor', async () => {
  const React = await import('react')
  const FakeEditor = React.forwardRef(function FakeEditor(props: any, _ref: unknown) {
    const mountedEditorRef = React.useRef<any>(null)
    React.useEffect(() => {
      const base: any = {
        currentModel: null,
        caretCallback: null,
        getModel: () => base.currentModel,
        setModel: (model: any) => { base.currentModel = model },
        getPosition: () => ({ lineNumber: 1, column: 1 }),
        setPosition: vi.fn(),
        revealLineInCenter: vi.fn(),
        focus: vi.fn(),
        updateOptions: vi.fn(),
        addAction: vi.fn(),
        getAction: () => ({ run: vi.fn() }),
      }
      // The editor subscribes to the Monaco text-position event with an "onDidChange…" method.
      const editor: any = new Proxy(base, {
        get(target, prop) {
          if (prop in target) return target[prop]
          if (typeof prop === 'string' && prop.startsWith('onDidChange')) {
            return (callback: any) => { target.caretCallback = callback }
          }
          return undefined
        },
      })
      monacoState.editors.push(editor)
      mountedEditorRef.current = editor
      props.onMount?.(editor, monacoState.api)
      // @monaco-editor/react disposes the current model on unmount unless keepCurrentModel is set.
      return () => {
        if (!props.keepCurrentModel) base.currentModel?.dispose?.()
        mountedEditorRef.current = null
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps -- test mock mounts the editor once (mirrors Monaco).
    }, [])
    return (
      <textarea
        aria-label="Fake Monaco"
        defaultValue={props.defaultValue || ''}
        onChange={(event) => {
          const value = event.target.value
          mountedEditorRef.current?.getModel()?.setValue?.(value)
          props.onChange?.(value)
        }}
      />
    )
  })
  return {
    default: FakeEditor,
    ensureMonacoLanguage: vi.fn(async () => undefined),
  }
})

vi.mock('../lib/editorModels', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/editorModels')>()
  return {
    ...actual,
    disposeEditorModel: vi.fn((filePath: string) => {
      const state = useStore.getState()
      disposeCalls.push({ path: filePath, primary: state.paneFiles.primary, secondary: state.paneFiles.secondary })
      actual.disposeEditorModel(filePath)
    }),
  }
})

const A = 'C:/workspace/a.ts'
const B = 'C:/workspace/b.ts'
const C = 'C:/workspace/c.ts'
const CONTENT: Record<string, string> = { [A]: 'const a = 1', [B]: 'const b = 1', [C]: 'const c = 1' }

function SplitHarness() {
  const editorSplit = useStore((state) => state.editorSplit)
  return (
    <>
      <CodeEditor pane="primary" />
      {editorSplit !== 'none' && <CodeEditor pane="secondary" />}
    </>
  )
}

function dragTab(tab: HTMLElement, target: HTMLElement) {
  const data: Record<string, string> = {}
  const dataTransfer = {
    effectAllowed: 'move',
    dropEffect: 'move',
    setData: (type: string, value: string) => { data[type] = value },
    getData: (type: string) => data[type] || '',
  }
  fireEvent.dragStart(tab, { dataTransfer })
  fireEvent.dragOver(target, { dataTransfer })
  fireEvent.drop(target, { dataTransfer })
  return data
}

beforeEach(() => {
  disposeAllEditorModels()
  disposeCalls.length = 0
  monacoState.created.length = 0
  monacoState.editors.length = 0
  monacoState.createModel.mockClear()
  monacoState.registerCompletionItemProvider.mockClear()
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
    allFiles: [A, B, C].map((path) => ({ name: path.split('/').pop()!, path, isDirectory: false })),
    settings: useStore.getState().settings,
  })
  vi.mocked(window.api.readFile).mockImplementation(async (filePath: string) => ({ content: CONTENT[filePath] ?? '', path: filePath }))
  vi.mocked(window.api.writeFile).mockReset()
  vi.mocked(window.api.writeFile).mockResolvedValue({ success: true })
  vi.mocked(window.api.lspDiagnostics).mockReset()
  vi.mocked(window.api.lspDiagnostics).mockResolvedValue([])
})

describe('split editor panes (#85)', () => {
  it('splits horizontally and vertically, opens the current file in pane 2, and closes the split', () => {
    const s = useStore.getState()
    s.ensureOpenTab(A, 'const a = 1')
    s.ensureOpenTab(B, 'const b = 1')
    s.setSelectedFile(A)

    s.splitEditor('horizontal')
    expect(useStore.getState().editorSplit).toBe('horizontal')
    expect(useStore.getState().paneFiles).toEqual({ primary: A, secondary: A })
    expect(useStore.getState().activePane).toBe('secondary')
    expect(useStore.getState().selectedFile).toBe(A)

    // Changing direction keeps both pane files.
    useStore.getState().setSelectedFile(B)
    expect(useStore.getState().paneFiles).toEqual({ primary: A, secondary: B })
    useStore.getState().splitEditor('vertical')
    expect(useStore.getState().editorSplit).toBe('vertical')
    expect(useStore.getState().paneFiles).toEqual({ primary: A, secondary: B })

    useStore.getState().closeSplit()
    expect(useStore.getState().editorSplit).toBe('none')
    expect(useStore.getState().paneFiles).toEqual({ primary: A, secondary: null })
    expect(useStore.getState().activePane).toBe('primary')
    expect(useStore.getState().selectedFile).toBe(A)
  })

  it('switches focus between panes, updates selectedFile, and marks the focused pane', () => {
    const s = useStore.getState()
    s.ensureOpenTab(A, 'const a = 1')
    s.ensureOpenTab(B, 'const b = 1')
    s.setSelectedFile(A)
    s.splitEditor('horizontal')
    s.setPaneFile('secondary', B)
    s.focusPane('primary')
    expect(useStore.getState().selectedFile).toBe(A)

    render(<SplitHarness />)
    const pane1 = screen.getByRole('region', { name: 'Editor pane 1' })
    const pane2 = screen.getByRole('region', { name: 'Editor pane 2' })
    expect(pane1).toHaveClass('is-active')
    expect(pane2).not.toHaveClass('is-active')

    fireEvent.mouseDown(pane2)
    expect(useStore.getState().activePane).toBe('secondary')
    expect(useStore.getState().selectedFile).toBe(B)
    expect(pane2).toHaveClass('is-active')
    expect(pane1).not.toHaveClass('is-active')

    const primaryTabs = within(screen.getByRole('tablist', { name: 'Editor pane 1 tabs' }))
    fireEvent.click(primaryTabs.getByRole('tab', { name: /a\.ts/ }))
    expect(useStore.getState().activePane).toBe('primary')
    expect(useStore.getState().selectedFile).toBe(A)
  })

  it('sends Save and Close Tab commands only to the focused pane', async () => {
    const s = useStore.getState()
    s.ensureOpenTab(A, 'const a = 1')
    s.ensureOpenTab(B, 'const b = 1')
    s.setSelectedFile(A)
    s.splitEditor('horizontal')
    s.setPaneFile('secondary', B)
    s.focusPane('secondary')

    render(<SplitHarness />)
    await screen.findAllByLabelText('Fake Monaco')

    act(() => { window.dispatchEvent(new Event('vd:code-save')) })
    await waitFor(() => expect(window.api.writeFile).toHaveBeenCalledWith(B, 'const b = 1'))
    expect(window.api.writeFile).toHaveBeenCalledTimes(1)

    vi.mocked(window.api.writeFile).mockClear()
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    await waitFor(() => expect(window.api.writeFile).toHaveBeenCalledWith(B, 'const b = 1'))
    expect(window.api.writeFile).toHaveBeenCalledTimes(1)

    vi.mocked(window.api.writeFile).mockClear()
    act(() => { useStore.getState().focusPane('primary') })
    act(() => { window.dispatchEvent(new Event('vd:code-save')) })
    await waitFor(() => expect(window.api.writeFile).toHaveBeenCalledWith(A, 'const a = 1'))
    expect(window.api.writeFile).toHaveBeenCalledTimes(1)

    act(() => { useStore.getState().focusPane('secondary') })
    act(() => { window.dispatchEvent(new Event('vd:code-close-tab')) })
    await waitFor(() => expect(useStore.getState().openFiles).toEqual([A]))
    expect(useStore.getState().paneFiles.primary).toBe(A)
    expect(useStore.getState().paneFiles.secondary).toBe(A)

    // Ctrl+W also acts on the focused pane only.
    vi.mocked(window.api.writeFile).mockClear()
    act(() => { useStore.getState().setPaneFile('primary', B) })
    fireEvent.keyDown(window, { key: 'w', ctrlKey: true })
    await waitFor(() => expect(useStore.getState().openFiles).not.toContain(A))
    expect(useStore.getState().openFiles).toEqual([B])
  })

  it('drags a tab to the other pane, keeps the dirty buffer, and reuses one model', async () => {
    const s = useStore.getState()
    s.ensureOpenTab(A, 'const a = 1')
    s.ensureOpenTab(B, 'const b = 1')
    s.applyTabEdit(A, 'const a = 2')
    s.setSelectedFile(A)
    s.splitEditor('horizontal')
    s.setPaneFile('primary', A)
    s.setPaneFile('secondary', B)
    s.focusPane('primary')

    render(<SplitHarness />)
    await screen.findAllByLabelText('Fake Monaco')
    const modelBefore = getEditorModel(A)
    expect(modelBefore).toBeDefined()
    const createdForA = monacoState.created.filter((entry) => entry.path.includes('a.ts')).length
    expect(createdForA).toBe(1)

    const primaryTabs = within(screen.getByRole('tablist', { name: 'Editor pane 1 tabs' }))
    const pane2 = screen.getByRole('region', { name: 'Editor pane 2' })
    dragTab(primaryTabs.getByRole('tab', { name: /a\.ts/ }), pane2)

    expect(useStore.getState().paneFiles).toEqual({ primary: A, secondary: A })
    expect(useStore.getState().activePane).toBe('secondary')
    expect(useStore.getState().selectedFile).toBe(A)
    expect(useStore.getState().openTabs[A].content).toBe('const a = 2')
    expect(useStore.getState().getDirtyFiles()).toEqual([{ path: A, content: 'const a = 2' }])
    expect(monacoState.created.filter((entry) => entry.path.includes('a.ts')).length).toBe(1)
    expect(getEditorModel(A)).toBe(modelBefore)
    expect(getEditorModel(A)?.getValue()).toBe('const a = 2')
  })

  it('disposes a model only after no pane shows that path, and collapses the split on the last tab', async () => {
    const s = useStore.getState()
    s.ensureOpenTab(A, 'const a = 1')
    s.ensureOpenTab(B, 'const b = 1')
    s.setSelectedFile(A)
    s.splitEditor('horizontal')
    s.setPaneFile('primary', A)
    s.setPaneFile('secondary', A)

    render(<SplitHarness />)
    await screen.findAllByLabelText('Fake Monaco')
    expect(getEditorModel(A)).toBeDefined()

    act(() => { window.dispatchEvent(new Event('vd:code-close-tab')) })
    await waitFor(() => expect(useStore.getState().openFiles).toEqual([B]))
    expect(disposeCalls.filter((call) => call.path === A)).toHaveLength(1)
    const disposeA = disposeCalls.find((call) => call.path === A)!
    expect(disposeA.primary).not.toBe(A)
    expect(disposeA.secondary).not.toBe(A)
    expect(useStore.getState().paneFiles).toEqual({ primary: B, secondary: B })
    expect(useStore.getState().editorSplit).toBe('horizontal')
    expect(getEditorModel(A)).toBeUndefined()

    // Closing the last open tab empties both panes and collapses the split.
    act(() => { window.dispatchEvent(new Event('vd:code-close-tab')) })
    await waitFor(() => expect(useStore.getState().openFiles).toEqual([]))
    expect(disposeCalls.filter((call) => call.path === B)).toHaveLength(1)
    expect(useStore.getState().editorSplit).toBe('none')
    expect(useStore.getState().activePane).toBe('primary')
    expect(useStore.getState().paneFiles).toEqual({ primary: null, secondary: null })
    expect(useStore.getState().selectedFile).toBeNull()
    expect(screen.queryByRole('region', { name: 'Editor pane 2' })).not.toBeInTheDocument()
  })

  it('moves a closing pane file to the next open tab before the split can collapse', () => {
    const s = useStore.getState()
    s.ensureOpenTab(A, 'const a = 1')
    s.ensureOpenTab(B, 'const b = 1')
    s.setSelectedFile(A)
    s.splitEditor('horizontal')
    s.setPaneFile('primary', A)
    s.setPaneFile('secondary', B)
    s.focusPane('secondary')

    useStore.getState().closeOpenFile(B)
    expect(useStore.getState().paneFiles).toEqual({ primary: A, secondary: A })
    expect(useStore.getState().editorSplit).toBe('horizontal')
    expect(useStore.getState().selectedFile).toBe(A)
  })

  it('keeps a dirty tab through split, move, and close split, and Save all writes it once (#78)', async () => {
    const s = useStore.getState()
    s.ensureOpenTab(A, 'const a = 1')
    s.ensureOpenTab(B, 'const b = 1')
    s.applyTabEdit(A, 'const a = 9')
    s.setSelectedFile(A)
    s.splitEditor('horizontal')
    s.setPaneFile('primary', B)
    s.setPaneFile('secondary', A)
    s.focusPane('secondary')

    render(<SplitHarness />)
    await screen.findAllByLabelText('Fake Monaco')
    dragTab(
      within(screen.getByRole('tablist', { name: 'Editor pane 2 tabs' })).getByRole('tab', { name: /a\.ts/ }),
      screen.getByRole('region', { name: 'Editor pane 1' }),
    )
    expect(useStore.getState().paneFiles).toEqual({ primary: A, secondary: A })

    act(() => { useStore.getState().closeSplit() })
    expect(useStore.getState().editorSplit).toBe('none')
    expect(useStore.getState().openTabs[A].content).toBe('const a = 9')
    expect(useStore.getState().getDirtyFiles()).toEqual([{ path: A, content: 'const a = 9' }])
    expect(screen.queryByRole('region', { name: 'Editor pane 2' })).not.toBeInTheDocument()

    vi.mocked(window.api.writeFile).mockClear()
    act(() => { window.dispatchEvent(new Event('vd:code-save-all')) })
    await waitFor(() => expect(window.api.writeFile).toHaveBeenCalledWith(A, 'const a = 9'))
    expect(window.api.writeFile).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(useStore.getState().getDirtyFiles()).toEqual([]))
  })

  it('keeps the shared model alive across Close Split and saves the dirty buffer once', async () => {
    const s = useStore.getState()
    s.ensureOpenTab(A, 'const a = 1')
    s.ensureOpenTab(B, 'const b = 1')
    s.setSelectedFile(A)
    s.splitEditor('horizontal')
    s.setPaneFile('primary', A)
    s.setPaneFile('secondary', A)
    s.focusPane('secondary')

    render(<SplitHarness />)
    await screen.findAllByLabelText('Fake Monaco')
    const modelBefore = getEditorModel(A)
    expect(modelBefore).toBeDefined()
    expect(modelBefore?.getValue()).toBe('const a = 1')
    const disposeSpy = vi.spyOn(modelBefore as any, 'dispose')

    const pane2 = screen.getByRole('region', { name: 'Editor pane 2' })
    fireEvent.change(within(pane2).getByLabelText('Fake Monaco'), { target: { value: 'const a = 2' } })
    expect(modelBefore?.getValue()).toBe('const a = 2')
    expect(useStore.getState().getDirtyFiles()).toEqual([{ path: A, content: 'const a = 2' }])

    act(() => { useStore.getState().closeSplit() })
    expect(useStore.getState().editorSplit).toBe('none')
    expect(screen.queryByRole('region', { name: 'Editor pane 2' })).not.toBeInTheDocument()

    const modelAfter = getEditorModel(A)
    expect(modelAfter).toBe(modelBefore)
    expect(modelAfter?.isDisposed()).toBe(false)
    expect(disposeSpy).not.toHaveBeenCalled()
    expect(disposeCalls.filter((call) => call.path === A)).toHaveLength(0)
    expect(useStore.getState().getDirtyFiles()).toEqual([{ path: A, content: 'const a = 2' }])

    // Undo history is still on that same model.
    const sharedModel = modelAfter as any
    expect(sharedModel.undo()).toBe(true)
    expect(sharedModel.getValue()).toBe('const a = 1')
    expect(sharedModel.redo()).toBe(true)
    expect(sharedModel.getValue()).toBe('const a = 2')

    vi.mocked(window.api.writeFile).mockClear()
    act(() => { window.dispatchEvent(new Event('vd:code-save-all')) })
    await waitFor(() => expect(window.api.writeFile).toHaveBeenCalledWith(A, 'const a = 2'))
    expect(window.api.writeFile).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(useStore.getState().getDirtyFiles()).toEqual([]))
    disposeSpy.mockRestore()
  })

  it('registers shared editor services once and reports the caret position from the focused pane only', async () => {
    const s = useStore.getState()
    s.ensureOpenTab(A, 'const a = 1')
    s.ensureOpenTab(B, 'const b = 1')
    s.setSelectedFile(A)
    s.splitEditor('horizontal')
    s.setPaneFile('primary', A)
    s.setPaneFile('secondary', B)
    s.focusPane('secondary')

    const positions: Array<{ line: number; column: number }> = []
    const onPosition = (event: Event) => { positions.push((event as CustomEvent).detail) }
    window.addEventListener('vd:cursor-position', onPosition)
    try {
      render(<SplitHarness />)
      await screen.findAllByLabelText('Fake Monaco')
      await waitFor(() => expect(monacoState.editors.length).toBeGreaterThanOrEqual(2))

      expect(monacoState.registerCompletionItemProvider).toHaveBeenCalledTimes(1)
      const [primaryEditor, secondaryEditor] = monacoState.editors.slice(-2)
      act(() => {
        primaryEditor.caretCallback({ position: { lineNumber: 2, column: 3 } })
        secondaryEditor.caretCallback({ position: { lineNumber: 4, column: 5 } })
      })
      expect(positions).toEqual([{ line: 4, column: 5 }])

      await waitFor(() => expect(window.api.lspDiagnostics).toHaveBeenCalledWith('C:/workspace', A))
      expect(window.api.lspDiagnostics).not.toHaveBeenCalledWith('C:/workspace', B)
    } finally {
      window.removeEventListener('vd:cursor-position', onPosition)
    }
  })
})
