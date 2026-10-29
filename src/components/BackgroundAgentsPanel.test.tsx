import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import BackgroundAgentsPanel from './BackgroundAgentsPanel'
import { useStore } from '../store'

describe('BackgroundAgentsPanel', () => {
  it('creates an isolated worktree and exposes a stoppable status entry', async () => {
    useStore.setState({ workspacePath: 'C:/workspace' })
    render(<BackgroundAgentsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Prepare worktree' }))
    await waitFor(() => expect(screen.getByText('Reviewer')).toBeInTheDocument())
    expect(screen.getByText('ready')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start agent' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Stop and remove worktree' }))
    await waitFor(() => expect(screen.getByText('stopped')).toBeInTheDocument())
    expect(vi.mocked(window.api.gitRemoveWorktree)).toHaveBeenCalled()
  })
})
