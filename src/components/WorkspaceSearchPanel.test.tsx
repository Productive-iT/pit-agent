import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../store'
import WorkspaceSearchPanel from './WorkspaceSearchPanel'

describe('WorkspaceSearchPanel', () => {
  beforeEach(() => {
    useStore.setState({
      workspacePath: 'C:/ws',
      openFiles: [],
      openTabs: {},
      selectedFile: null,
    })
    vi.mocked(window.api.workspaceSearch).mockReset()
    vi.mocked(window.api.workspaceSearchCancel).mockReset()
    vi.mocked(window.api.workspaceSearch).mockResolvedValue({
      matches: [{
        id: 'C:/ws/a.ts:1:0:0',
        path: 'C:/ws/a.ts',
        line: 1,
        column: 1,
        endColumn: 4,
        matchText: 'foo',
        lineBefore: 'foo bar',
        lineAfter: 'baz bar',
      }],
      truncated: false,
      skipped: [],
      fingerprints: { 'C:/ws/a.ts': { mtimeMs: 1, size: 7, hash: 'h' } },
      filesSearched: 1,
      searchId: 'ws-1',
    })
    vi.mocked(window.api.workspaceSearchCancel).mockResolvedValue({ success: true })
  })

  it('runs search and can cancel', async () => {
    let resolveSearch: (value: Record<string, unknown>) => void = () => {}
    vi.mocked(window.api.workspaceSearch).mockImplementation(() => new Promise<Record<string, unknown>>((resolve) => { resolveSearch = resolve }))
    render(<WorkspaceSearchPanel />)
    fireEvent.change(screen.getByLabelText('Search in files'), { target: { value: 'foo' } })
    fireEvent.click(screen.getByLabelText('Run search'))
    await screen.findByLabelText('Cancel search')
    fireEvent.click(screen.getByLabelText('Cancel search'))
    expect(window.api.workspaceSearchCancel).toHaveBeenCalled()
    resolveSearch({ cancelled: true, error: 'Search cancelled.', searchId: 'ws-1' })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/cancel/i))
  })

  it('shows preview and confirm for replace all', async () => {
    render(<WorkspaceSearchPanel />)
    fireEvent.change(screen.getByLabelText('Search in files'), { target: { value: 'foo' } })
    fireEvent.change(screen.getByLabelText('Replace in files'), { target: { value: 'baz' } })
    fireEvent.click(screen.getByLabelText('Run search'))
    await screen.findByText(/foo bar/)
    fireEvent.click(screen.getByRole('button', { name: 'Replace all' }))
    expect(screen.getByRole('dialog', { name: 'Confirm replace' })).toHaveTextContent(/1 match/)
  })
})
