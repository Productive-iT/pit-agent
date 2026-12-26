import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../store'
import CodeEditor from './CodeEditor'

vi.mock('../lib/monacoEditor', async () => {
  const React = await import('react')
  const FakeEditor = React.forwardRef(function FakeEditor(props: any, _ref: unknown) {
    return React.createElement('textarea', {
      'aria-label': 'Fake Monaco',
      defaultValue: props.defaultValue || '',
      onChange: (event: any) => props.onChange?.(event.target.value),
      onFocus: () => props.onMount?.({
        getModel: () => null,
        setModel: vi.fn(),
        getPosition: () => ({ lineNumber: 1, column: 1 }),
        onDidChangeCursorPosition: vi.fn(),
        updateOptions: vi.fn(),
        addAction: vi.fn(),
        getAction: () => ({ run: vi.fn() }),
      }, {
        KeyCode: { F12: 1, F2: 2 },
        KeyMod: { CtrlCmd: 1, Shift: 2 },
        languages: { registerCompletionItemProvider: () => ({ dispose: vi.fn() }), CompletionItemKind: { Text: 1 } },
        editor: {
          setModelLanguage: vi.fn(),
          getModel: () => null,
          createModel: () => ({
            getValue: () => '',
            setValue: vi.fn(),
            getLanguageId: () => 'plaintext',
            isDisposed: () => false,
            dispose: vi.fn(),
          }),
        },
        Uri: { parse: (value: string) => ({ path: value }) },
      }),
    })
  })
  return {
    default: FakeEditor,
    ensureMonacoLanguage: vi.fn(async () => undefined),
  }
})

describe('CodeEditor per-tab dirty buffers', () => {
  beforeEach(() => {
    useStore.setState({
      workspacePath: 'C:/workspace',
      selectedFile: null,
      openFiles: [],
      openTabs: {},
      fileContent: '',
      fileDirty: false,
      dirtyFiles: [],
      fileEditHistory: [],
      allFiles: [
        { name: 'a.ts', path: 'C:/workspace/a.ts', isDirectory: false },
        { name: 'b.ts', path: 'C:/workspace/b.ts', isDirectory: false },
      ],
      settings: useStore.getState().settings,
    })
    vi.mocked(window.api.readFile).mockImplementation(async (filePath: string) => {
      if (filePath.endsWith('a.ts')) return { content: 'const a = 1', path: filePath }
      if (filePath.endsWith('b.ts')) return { content: 'const b = 1', path: filePath }
      return { content: '', path: filePath }
    })
    vi.mocked(window.api.writeFile).mockReset()
    vi.mocked(window.api.writeFile).mockResolvedValue({ success: true })
    vi.mocked(window.api.lspDiagnostics).mockResolvedValue([])
  })

  it('keeps independent dirty state across tab switches', async () => {
    useStore.getState().ensureOpenTab('C:/workspace/a.ts', 'const a = 1')
    useStore.getState().ensureOpenTab('C:/workspace/b.ts', 'const b = 1')
    useStore.getState().setSelectedFile('C:/workspace/a.ts')
    render(<CodeEditor />)
    await screen.findByLabelText('Fake Monaco')
    act(() => { useStore.getState().applyTabEdit('C:/workspace/a.ts', 'const a = 2') })
    expect(useStore.getState().fileDirty).toBe(true)
    act(() => { useStore.getState().setSelectedFile('C:/workspace/b.ts') })
    expect(useStore.getState().openTabs['C:/workspace/a.ts'].content).toBe('const a = 2')
    expect(useStore.getState().openTabs['C:/workspace/b.ts'].content).toBe('const b = 1')
    expect(useStore.getState().getDirtyFiles()).toEqual([{ path: 'C:/workspace/a.ts', content: 'const a = 2' }])
  })

  it('Accept marks dirty without writing; Reject stays in buffer', async () => {
    useStore.getState().ensureOpenTab('C:/workspace/a.ts', 'before')
    useStore.getState().setSelectedFile('C:/workspace/a.ts')
    useStore.getState().addFileEdit({ path: 'C:/workspace/a.ts', before: 'before', after: 'after' })
    render(<CodeEditor />)
    await screen.findByRole('button', { name: 'Accept all' })
    fireEvent.click(screen.getByRole('button', { name: 'Accept all' }))
    expect(window.api.writeFile).not.toHaveBeenCalled()
    expect(useStore.getState().openTabs['C:/workspace/a.ts'].content).toBe('after')
    expect(useStore.getState().fileDirty).toBe(true)

    useStore.getState().markTabSaved('C:/workspace/a.ts', 'after')
    useStore.getState().addFileEdit({ path: 'C:/workspace/a.ts', before: 'before', after: 'after' })
    await screen.findByRole('button', { name: 'Reject all' })
    vi.mocked(window.api.writeFile).mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Reject all' }))
    expect(window.api.writeFile).not.toHaveBeenCalled()
    expect(useStore.getState().openTabs['C:/workspace/a.ts'].content).toBe('before')
  })

  it('dispatches distinct save vs save-all events', async () => {
    useStore.getState().ensureOpenTab('C:/workspace/a.ts', 'a')
    useStore.getState().ensureOpenTab('C:/workspace/b.ts', 'b')
    useStore.getState().applyTabEdit('C:/workspace/a.ts', 'a2')
    useStore.getState().applyTabEdit('C:/workspace/b.ts', 'b2')
    useStore.getState().setSelectedFile('C:/workspace/a.ts')
    render(<CodeEditor />)
    await screen.findByLabelText('Fake Monaco')

    window.dispatchEvent(new Event('vd:code-save'))
    await waitFor(() => expect(window.api.writeFile).toHaveBeenCalledWith('C:/workspace/a.ts', 'a2'))
    expect(window.api.writeFile).toHaveBeenCalledTimes(1)

    vi.mocked(window.api.writeFile).mockClear()
    window.dispatchEvent(new Event('vd:code-save-all'))
    await waitFor(() => expect(window.api.writeFile).toHaveBeenCalledWith('C:/workspace/b.ts', 'b2'))
    // a.ts was already saved by vd:code-save; save-all only persists remaining dirty tabs
    expect(window.api.writeFile).toHaveBeenCalledTimes(1)
    expect(window.api.writeFile).not.toHaveBeenCalledWith('C:/workspace/a.ts', expect.anything())
  })

  it('rename keeps the open buffer via retargetOpenTab', () => {
    useStore.getState().ensureOpenTab('C:/workspace/a.ts', 'keep-me')
    useStore.getState().applyTabEdit('C:/workspace/a.ts', 'edited')
    useStore.getState().retargetOpenTab('C:/workspace/a.ts', 'C:/workspace/renamed.ts')
    expect(useStore.getState().openTabs['C:/workspace/renamed.ts']?.content).toBe('edited')
    expect(useStore.getState().openTabs['C:/workspace/a.ts']).toBeUndefined()
    expect(useStore.getState().openFiles).toContain('C:/workspace/renamed.ts')
  })
})

describe('store dirtyFiles helpers', () => {
  beforeEach(() => {
    useStore.setState({ openFiles: [], openTabs: {}, selectedFile: null, fileContent: '', fileDirty: false, dirtyFiles: [] })
  })

  it('setFileContent hydrates clean; setFileDirty bumps version', () => {
    useStore.getState().setSelectedFile('C:/workspace/a.ts')
    useStore.getState().setFileContent('const x = 1')
    expect(useStore.getState().fileDirty).toBe(false)
    useStore.getState().setFileDirty(true)
    expect(useStore.getState().fileDirty).toBe(true)
    expect(useStore.getState().getDirtyFiles()[0]?.path).toBe('C:/workspace/a.ts')
  })
})
