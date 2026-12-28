import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import MoveProgressBanner from './MoveProgressBanner'
import type { MoveProgress } from '../lib/moveProgress'

describe('MoveProgressBanner', () => {
  const originalProgress = window.api.onRenameProgress
  const originalCancel = window.api.cancelRename

  afterEach(() => {
    window.api.onRenameProgress = originalProgress
    window.api.cancelRename = originalCancel
  })

  it('shows copy progress, cancels the move, and clears on cancel', async () => {
    let onProgress: ((progress: MoveProgress) => void) | undefined
    const cancel = vi.fn().mockResolvedValue({ success: true })
    window.api.onRenameProgress = (cb) => { onProgress = cb; return () => {} }
    window.api.cancelRename = cancel
    const view = render(<MoveProgressBanner />)
    expect(view.container.querySelector('.vd-move-progress')).toBeNull()

    await act(async () => {
      onProgress?.({
        operationId: 'move-1', from: '/a/big', to: '/b/big', phase: 'copying',
        bytesCopied: 50, totalBytes: 100, filesCopied: 0, totalFiles: 2,
      })
    })
    expect(view.getByText('Moving big: 50% (0/2 files)')).toBeInTheDocument()
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }))
    expect(cancel).toHaveBeenCalledWith('move-1')

    await act(async () => {
      onProgress?.({
        operationId: 'move-1', from: '/a/big', to: '/b/big', phase: 'finalizing',
        bytesCopied: 100, totalBytes: 100, filesCopied: 2, totalFiles: 2,
      })
    })
    expect(view.getByText('Moving big: Finalizing move')).toBeInTheDocument()
    expect(view.queryByRole('button', { name: 'Cancel' })).toBeNull()

    await act(async () => {
      onProgress?.({
        operationId: 'move-1', from: '/a/big', to: '/b/big', phase: 'deleting-source',
        bytesCopied: 100, totalBytes: 100, filesCopied: 2, totalFiles: 2,
      })
    })
    expect(view.getByText('Moving big: Removing source')).toBeInTheDocument()
    expect(view.queryByRole('button', { name: 'Cancel' })).toBeNull()

    await act(async () => {
      onProgress?.({
        operationId: 'move-1', from: '/a/big', to: '/b/big', phase: 'cancelled',
        bytesCopied: 50, totalBytes: 100, filesCopied: 0, totalFiles: 2,
      })
    })
    expect(view.container.querySelector('.vd-move-progress')).toBeNull()
  })
})
