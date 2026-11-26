import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRef, useState } from 'react'
import ExplorerTree, { PAGE_SIZE, type ExplorerTreeHandle } from './ExplorerTree'
import type { FileEntry } from '../types'

const root = 'C:/workspace'
const srcDir: FileEntry = { name: 'src', path: `${root}/src`, isDirectory: true }
const mainFile: FileEntry = { name: 'main.ts', path: `${root}/main.ts`, isDirectory: false }
const linkDir: FileEntry = { name: 'vendor', path: `${root}/vendor`, isDirectory: true, isSymlink: true }
const nestedFile: FileEntry = { name: 'app.ts', path: `${root}/src/app.ts`, isDirectory: false }

describe('ExplorerTree', () => {
  beforeEach(() => {
    vi.mocked(window.api.readDirectory).mockReset()
    vi.mocked(window.api.readDirectory).mockImplementation(async (dirPath: string) => {
      if (dirPath === root) return [srcDir, mainFile, linkDir]
      if (dirPath === srcDir.path) return [nestedFile]
      return []
    })
  })

  it('shows empty-workspace CTA that calls onOpenFolder', () => {
    const onOpenFolder = vi.fn()
    render(<ExplorerTree workspacePath={null} selectedPath={null} onSelect={vi.fn()} onOpenFile={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={onOpenFolder} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Folder' }))
    expect(onOpenFolder).toHaveBeenCalledOnce()
  })

  it('loads root nodes after Open Folder / workspace set', async () => {
    render(<ExplorerTree workspacePath={root} selectedPath={null} onSelect={vi.fn()} onOpenFile={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('treeitem', { name: /main\.ts/ })).toBeInTheDocument())
    expect(screen.getByRole('treeitem', { name: /src/ })).toBeInTheDocument()
    expect(window.api.readDirectory).toHaveBeenCalledWith(root)
  })

  it('expand loads children once; collapse keeps cache', async () => {
    render(<ExplorerTree workspacePath={root} selectedPath={null} onSelect={vi.fn()} onOpenFile={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={vi.fn()} />)
    const src = await screen.findByRole('treeitem', { name: /src/ })
    fireEvent.click(src)
    await waitFor(() => expect(screen.getByRole('treeitem', { name: 'app.ts' })).toBeInTheDocument())
    expect(window.api.readDirectory).toHaveBeenCalledWith(srcDir.path)
    const callsAfterExpand = vi.mocked(window.api.readDirectory).mock.calls.length
    fireEvent.click(screen.getByRole('treeitem', { name: 'src' }))
    await waitFor(() => expect(screen.queryByRole('treeitem', { name: 'app.ts' })).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('treeitem', { name: 'src' }))
    await waitFor(() => expect(screen.getByRole('treeitem', { name: 'app.ts' })).toBeInTheDocument())
    expect(vi.mocked(window.api.readDirectory).mock.calls.length).toBe(callsAfterExpand)
  })

  it('opens a file on click', async () => {
    const onOpenFile = vi.fn()
    const onSelect = vi.fn()
    render(<ExplorerTree workspacePath={root} selectedPath={null} onSelect={onSelect} onOpenFile={onOpenFile} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={vi.fn()} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: /main\.ts/ }))
    expect(onSelect).toHaveBeenCalledWith(mainFile)
    expect(onOpenFile).toHaveBeenCalledWith(mainFile)
  })

  it('does not expand symlink directories', async () => {
    render(<ExplorerTree workspacePath={root} selectedPath={null} onSelect={vi.fn()} onOpenFile={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={vi.fn()} />)
    const vendor = await screen.findByRole('treeitem', { name: /vendor/ })
    expect(vendor).not.toHaveAttribute('aria-expanded')
    fireEvent.click(vendor)
    expect(window.api.readDirectory).not.toHaveBeenCalledWith(linkDir.path)
    expect(vendor).not.toHaveAttribute('aria-expanded')
  })

  it('ArrowRight expands and ArrowLeft collapses', async () => {
    render(<ExplorerTree workspacePath={root} selectedPath={null} onSelect={vi.fn()} onOpenFile={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={vi.fn()} />)
    const tree = await screen.findByRole('tree', { name: 'Code explorer files' })
    const src = await screen.findByRole('treeitem', { name: 'src' })
    src.focus()
    fireEvent.keyDown(tree, { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getByRole('treeitem', { name: 'src' })).toHaveAttribute('aria-expanded', 'true'))
    await waitFor(() => expect(screen.getByRole('treeitem', { name: 'app.ts' })).toBeInTheDocument())
    fireEvent.keyDown(tree, { key: 'ArrowLeft' })
    await waitFor(() => expect(screen.getByRole('treeitem', { name: 'src' })).toHaveAttribute('aria-expanded', 'false'))
  })

  it('rename reloadDirs refreshes the parent directory', async () => {
    const handle = createRef<ExplorerTreeHandle>()
    render(<ExplorerTree ref={handle} workspacePath={root} selectedPath={mainFile.path} onSelect={vi.fn()} onOpenFile={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={vi.fn()} />)
    await screen.findByRole('treeitem', { name: /main\.ts/ })
    const renamed: FileEntry = { name: 'renamed.ts', path: `${root}/renamed.ts`, isDirectory: false }
    vi.mocked(window.api.readDirectory).mockImplementation(async (dirPath: string) => {
      if (dirPath === root) return [srcDir, renamed, linkDir]
      return []
    })
    handle.current?.reloadDirs([root])
    await waitFor(() => expect(screen.getByRole('treeitem', { name: /renamed\.ts/ })).toBeInTheDocument())
    expect(screen.queryByRole('treeitem', { name: /main\.ts/ })).not.toBeInTheDocument()
  })

  it('shows Show more when a directory has more than 200 entries', async () => {
    const many = Array.from({ length: PAGE_SIZE + 5 }, (_, index) => ({
      name: `file-${index}.ts`,
      path: `${root}/file-${index}.ts`,
      isDirectory: false,
    }))
    vi.mocked(window.api.readDirectory).mockResolvedValue(many)
    render(<ExplorerTree workspacePath={root} selectedPath={null} onSelect={vi.fn()} onOpenFile={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={vi.fn()} />)
    const more = await screen.findByRole('treeitem', { name: /Show more/ })
    expect(more).toHaveTextContent('5 more')
    expect(screen.getByRole('treeitem', { name: /file-0\.ts/ })).toBeInTheDocument()
    expect(screen.queryByRole('treeitem', { name: /file-200\.ts/ })).not.toBeInTheDocument()
    fireEvent.click(more)
    await waitFor(() => expect(screen.getByRole('treeitem', { name: /file-200\.ts/ })).toBeInTheDocument())
  })

  it('exposes nested group when expanded', async () => {
    render(<ExplorerTree workspacePath={root} selectedPath={null} onSelect={vi.fn()} onOpenFile={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={vi.fn()} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: /src/ }))
    const src = await screen.findByRole('treeitem', { name: /src/ })
    await waitFor(() => expect(within(src).getByRole('group')).toBeInTheDocument())
  })

  it('clicking a nested file opens it without collapsing or selecting the folder', async () => {
    const onOpenFile = vi.fn()
    function Harness() {
      const [selected, setSelected] = useState<string | null>(null)
      return <ExplorerTree
        workspacePath={root}
        selectedPath={selected}
        onSelect={(entry) => setSelected(entry.path)}
        onOpenFile={onOpenFile}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onOpenFolder={vi.fn()}
      />
    }
    render(<Harness />)
    fireEvent.click(await screen.findByRole('treeitem', { name: 'src' }))
    await waitFor(() => expect(screen.getByRole('treeitem', { name: 'app.ts' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('treeitem', { name: 'app.ts' }))
    expect(onOpenFile).toHaveBeenCalledWith(nestedFile)
    const src = screen.getByRole('treeitem', { name: 'src' })
    const app = screen.getByRole('treeitem', { name: 'app.ts' })
    expect(src).toHaveAttribute('aria-expanded', 'true')
    expect(src).toHaveAttribute('aria-selected', 'false')
    expect(app).toHaveAttribute('aria-selected', 'true')
  })

  it('focusing a nested item sets tabIndex 0 on that item only', async () => {
    render(<ExplorerTree workspacePath={root} selectedPath={null} onSelect={vi.fn()} onOpenFile={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={vi.fn()} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: 'src' }))
    const app = await screen.findByRole('treeitem', { name: 'app.ts' })
    app.focus()
    await waitFor(() => expect(app).toHaveAttribute('tabIndex', '0'))
    expect(screen.getByRole('treeitem', { name: 'src' })).toHaveAttribute('tabIndex', '-1')
    expect(screen.getByRole('treeitem', { name: 'main.ts' })).toHaveAttribute('tabIndex', '-1')
  })

  it('deleting an expanded dir clears its cache via purgeSubtree', async () => {
    const handle = createRef<ExplorerTreeHandle>()
    render(<ExplorerTree ref={handle} workspacePath={root} selectedPath={srcDir.path} onSelect={vi.fn()} onOpenFile={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={vi.fn()} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: 'src' }))
    await waitFor(() => expect(screen.getByRole('treeitem', { name: 'app.ts' })).toBeInTheDocument())
    const callsAfterExpand = vi.mocked(window.api.readDirectory).mock.calls.length
    handle.current?.purgeSubtree(srcDir.path)
    await waitFor(() => {
      expect(screen.queryByRole('treeitem', { name: 'app.ts' })).not.toBeInTheDocument()
      expect(screen.getByRole('treeitem', { name: 'src' })).toHaveAttribute('aria-expanded', 'false')
    })
    fireEvent.click(screen.getByRole('treeitem', { name: 'src' }))
    await waitFor(() => expect(screen.getByRole('treeitem', { name: 'app.ts' })).toBeInTheDocument())
    expect(vi.mocked(window.api.readDirectory).mock.calls.length).toBeGreaterThan(callsAfterExpand)
  })
})
