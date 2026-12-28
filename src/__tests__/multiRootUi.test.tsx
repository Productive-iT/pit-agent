/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/** Renderer coverage for multi-root tree and tab root badges (#92). */
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import ExplorerTree from '../components/ExplorerTree'
import { rootBadgeForPath } from '../lib/workspaceRoots'

const roots = [
  { id: 'root-1', path: 'C:/work/alpha', name: 'alpha' },
  { id: 'root-2', path: 'C:/work/beta', name: 'beta' },
]

describe('multi-root ExplorerTree and root badges (#92)', () => {
  it('renders every root as a top node with its name and a remove action when more than one root exists', async () => {
    const readDirectory = window.api.readDirectory as unknown as ReturnType<typeof vi.fn>
    readDirectory.mockReset()
    readDirectory.mockResolvedValue([])
    const onRemoveRoot = vi.fn()
    render(<ExplorerTree workspacePath="C:/work/alpha" roots={roots} selectedPath={null} onSelect={vi.fn()} onOpenFile={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onOpenFolder={vi.fn()} onRemoveRoot={onRemoveRoot} />)
    expect(screen.getByRole('treeitem', { name: 'alpha' })).toBeInTheDocument()
    expect(screen.getByRole('treeitem', { name: 'beta' })).toBeInTheDocument()
    await waitFor(() => expect(readDirectory).toHaveBeenCalledWith('C:/work/alpha'))
    expect(readDirectory).toHaveBeenCalledWith('C:/work/beta')
    fireEvent.click(screen.getByRole('button', { name: 'Remove beta from workspace' }))
    expect(onRemoveRoot).toHaveBeenCalledWith('root-2')
  })

  it('shows a root badge only when the same file name exists in two roots', () => {
    expect(rootBadgeForPath('C:/work/alpha/index.ts', roots, ['C:/work/alpha/index.ts', 'C:/work/beta/index.ts'])).toBe('alpha')
    expect(rootBadgeForPath('C:/work/beta/index.ts', roots, ['C:/work/alpha/index.ts', 'C:/work/beta/index.ts'])).toBe('beta')
    expect(rootBadgeForPath('C:/work/alpha/only.ts', roots, ['C:/work/alpha/only.ts', 'C:/work/beta/index.ts'])).toBeNull()
    expect(rootBadgeForPath('C:/work/alpha/index.ts', [roots[0]], ['C:/work/alpha/index.ts', 'C:/work/beta/index.ts'])).toBeNull()
  })
})
