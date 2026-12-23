import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../store'
import { mergeLayoutPreferences } from '../lib/layoutPersistence'
import CodeWorkspace from './CodeWorkspace'

vi.mock('./CodeEditor', () => ({
  default: () => <div aria-label="Editor empty state">Open a file to start editing</div>,
  promptDeleteOpenFile: vi.fn(async () => 'close' as const),
}))
vi.mock('./GitPanel', () => ({ default: () => <div>Source Control</div> }))
vi.mock('./MultiTerminal', () => ({ default: () => <div>Terminal</div> }))
vi.mock('./WorkspaceSearchPanel', () => ({ default: () => <div aria-label="Workspace search and replace">Search results</div> }))
vi.mock('./AgentChat', () => ({ default: () => <div>Agent composer</div> }))

describe('CodeWorkspace', () => {
  beforeEach(() => {
    useStore.setState({
      workspacePath: '', files: [], selectedFile: null, openFiles: [], openTabs: {}, fileContent: '', fileDirty: false, dirtyFiles: [],
      editorSplit: 'none', paneFiles: { primary: null, secondary: null }, activePane: 'primary',
      settings: { ...useStore.getState().settings, layout: mergeLayoutPreferences(useStore.getState().settings.layout, { surface: 'code' }) },
    })
    vi.mocked(window.api.gitLog).mockResolvedValue([])
    vi.mocked(window.api.lspDiagnostics).mockResolvedValue([])
    vi.mocked(window.api.readDirectory).mockReset()
    vi.mocked(window.api.readDirectory).mockResolvedValue([])
  })

  it('does not crash without a folder and exposes real open-folder actions', async () => {
    const onOpenFolder = vi.fn().mockResolvedValue(undefined)
    const onLayout = vi.fn()
    render(<CodeWorkspace layout={useStore.getState().settings.layout!} onLayout={onLayout} onOpenFolder={onOpenFolder} onSettings={vi.fn()} onHelp={vi.fn()} onCommandPalette={vi.fn()} />)
    expect(screen.getByRole('region', { name: 'Code workspace' })).toBeInTheDocument()
    expect(screen.getByText('No folder open')).toBeInTheDocument()
    expect(screen.getByLabelText('Editor empty state')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Open folder' })[0])
    expect(onOpenFolder).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Open Folder' }))
    expect(onOpenFolder).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('menuitem', { name: 'View' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Toggle terminal' }))
    expect(onLayout).toHaveBeenCalledWith(expect.objectContaining({ terminalCollapsed: true }), true)
    window.dispatchEvent(new CustomEvent('vd:cursor-position', { detail: { line: 7, column: 12 } }))
    await waitFor(() => expect(screen.getByText('Ln 7, Col 12')).toBeInTheDocument())
    await waitFor(() => expect(window.api.gitLog).not.toHaveBeenCalledWith('', expect.anything()))
  })

  it('keeps workspace files, source control, terminal and mode status available', async () => {
    const layout = mergeLayoutPreferences(useStore.getState().settings.layout, { surface: 'code', workingMode: 'debug' })
    useStore.setState({
      workspacePath: 'C:/workspace',
      files: [{ name: 'main.ts', path: 'C:/workspace/main.ts', isDirectory: false }],
      selectedFile: 'C:/workspace/main.ts',
      openFiles: ['C:/workspace/main.ts'],
      fileContent: 'function main() {}',
      gitStatus: { branch: 'feature/ui', tracking: 'origin/feature/ui', ahead: 0, behind: 0, staged: [], modified: ['main.ts'], not_added: [], deleted: [], renamed: [], isClean: false },
      settings: { ...useStore.getState().settings, layout },
    })
    vi.mocked(window.api.readDirectory).mockResolvedValue([{ name: 'main.ts', path: 'C:/workspace/main.ts', isDirectory: false }])
    vi.mocked(window.api.gitLog).mockResolvedValue([{ hash: '123456789', date: 'today', message: 'Initial commit', author: 'VD' }])
    render(<CodeWorkspace layout={layout} onLayout={vi.fn()} onOpenFolder={vi.fn().mockResolvedValue(undefined)} onSettings={vi.fn()} onHelp={vi.fn()} onCommandPalette={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('treeitem', { name: /main\.ts/ })).toBeInTheDocument())
    expect(window.api.readDirectory).toHaveBeenCalledWith('C:/workspace')
    expect(screen.getByText(/⑂ feature\/ui/)).toBeInTheDocument()
    expect(screen.getByText('debug')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Source Control' }))
    expect(screen.getByText('Source Control', { selector: 'div' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Search' }))
    expect(screen.getByLabelText('Workspace search and replace')).toBeInTheDocument()
    await waitFor(() => expect(window.api.gitLog).toHaveBeenCalledWith('C:/workspace', 30))
  })

  it('dispatches distinct Save and Save all editor events', async () => {
    useStore.setState({
      workspacePath: 'C:/workspace',
      selectedFile: 'C:/workspace/a.ts',
      openFiles: ['C:/workspace/a.ts', 'C:/workspace/b.ts'],
      openTabs: {
        'C:/workspace/a.ts': { content: 'a2', savedContent: 'a', savedVersionId: 0, currentVersionId: 1, savedAltVersionId: null },
        'C:/workspace/b.ts': { content: 'b2', savedContent: 'b', savedVersionId: 0, currentVersionId: 1, savedAltVersionId: null },
      },
      fileDirty: true,
      dirtyFiles: [
        { path: 'C:/workspace/a.ts', content: 'a2' },
        { path: 'C:/workspace/b.ts', content: 'b2' },
      ],
      settings: { ...useStore.getState().settings, layout: mergeLayoutPreferences(useStore.getState().settings.layout, { surface: 'code' }) },
    })
    const save = vi.fn()
    const saveAll = vi.fn()
    window.addEventListener('vd:code-save', save)
    window.addEventListener('vd:code-save-all', saveAll)
    render(<CodeWorkspace layout={useStore.getState().settings.layout!} onLayout={vi.fn()} onOpenFolder={vi.fn().mockResolvedValue(undefined)} onSettings={vi.fn()} onHelp={vi.fn()} onCommandPalette={vi.fn()} />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'File' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Save' }))
    expect(save).toHaveBeenCalledTimes(1)
    expect(saveAll).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('menuitem', { name: 'File' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Save all' }))
    expect(saveAll).toHaveBeenCalledTimes(1)
    window.removeEventListener('vd:code-save', save)
    window.removeEventListener('vd:code-save-all', saveAll)
  })

  it('splits editor panes from the View menu and closes the split (#85)', () => {
    useStore.setState({
      workspacePath: 'C:/workspace',
      selectedFile: 'C:/workspace/a.ts',
      openFiles: ['C:/workspace/a.ts'],
      editorSplit: 'none',
      paneFiles: { primary: 'C:/workspace/a.ts', secondary: null },
      activePane: 'primary',
    })
    render(<CodeWorkspace layout={useStore.getState().settings.layout!} onLayout={vi.fn()} onOpenFolder={vi.fn().mockResolvedValue(undefined)} onSettings={vi.fn()} onHelp={vi.fn()} onCommandPalette={vi.fn()} />)

    fireEvent.click(screen.getByRole('menuitem', { name: 'View' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Split Right' }))
    expect(useStore.getState().editorSplit).toBe('horizontal')
    expect(useStore.getState().paneFiles).toEqual({ primary: 'C:/workspace/a.ts', secondary: 'C:/workspace/a.ts' })

    fireEvent.click(screen.getByRole('menuitem', { name: 'View' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Split Down' }))
    expect(useStore.getState().editorSplit).toBe('vertical')

    fireEvent.click(screen.getByRole('menuitem', { name: 'View' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close Split' }))
    expect(useStore.getState().editorSplit).toBe('none')
    expect(useStore.getState().paneFiles).toEqual({ primary: 'C:/workspace/a.ts', secondary: null })
  })
})
