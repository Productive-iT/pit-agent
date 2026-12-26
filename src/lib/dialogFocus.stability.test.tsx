/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
import { useEffect, useRef, type ReactNode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { attachDialogFocus } from './dialogFocus'

type Approval = { taskId: string; runId: string; taskName: string; prompt: string }

/** Mirrors ScheduledTaskApprovalOverlay: close handler lives in a ref; effect depends only on request. */
function ApprovalOverlay({
  request,
  onDecision,
}: {
  request: Approval | null
  onDecision: (approved: boolean) => void
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(() => onDecision(false))
  useEffect(() => { onCloseRef.current = () => onDecision(false) })
  useEffect(() => {
    if (!request) return
    return attachDialogFocus(dialogRef.current, () => onCloseRef.current())
  }, [request])
  if (!request) return null
  return (
    <div role="dialog" aria-label="Scheduled task approval">
      <div ref={dialogRef}>
        <button type="button" onClick={() => onDecision(false)}>Deny</button>
        <button type="button" onClick={() => onDecision(true)}>Approve</button>
      </div>
    </div>
  )
}

function ApprovalHost({ tick, children }: { tick: number; children: (onDecision: (approved: boolean) => void) => ReactNode }) {
  // New inline handler every render (simulates App.tsx parent re-renders while chat streams).
  const onDecision = (_approved: boolean) => { void tick }
  return <>{children(onDecision)}</>
}

describe('dialog focus stability across re-renders', () => {
  it('keeps Approve focused when the parent passes a new onDecision', async () => {
    const request: Approval = { taskId: 't1', runId: 'r1', taskName: 'Nightly', prompt: 'run checks' }
    const { rerender } = render(
      <ApprovalHost tick={0}>
        {(onDecision) => <ApprovalOverlay request={request} onDecision={onDecision} />}
      </ApprovalHost>,
    )

    const dialog = screen.getByRole('dialog', { name: 'Scheduled task approval' })
    const approve = screen.getByRole('button', { name: 'Approve' })
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    approve.focus()
    expect(document.activeElement).toBe(approve)

    rerender(
      <ApprovalHost tick={1}>
        {(onDecision) => <ApprovalOverlay request={request} onDecision={onDecision} />}
      </ApprovalHost>,
    )
    await act(async () => { await Promise.resolve() })

    expect(document.activeElement).toBe(approve)
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('Escape still denies after the parent swaps onDecision identity', async () => {
    const request: Approval = { taskId: 't1', runId: 'r1', taskName: 'Nightly', prompt: 'run checks' }
    const decisions: boolean[] = []
    const { rerender } = render(
      <ApprovalHost tick={0}>
        {() => <ApprovalOverlay request={request} onDecision={(approved) => { decisions.push(approved) }} />}
      </ApprovalHost>,
    )
    rerender(
      <ApprovalHost tick={1}>
        {() => <ApprovalOverlay request={request} onDecision={(approved) => { decisions.push(approved) }} />}
      </ApprovalHost>,
    )
    await act(async () => { await Promise.resolve() })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(decisions).toEqual([false])
  })
})
