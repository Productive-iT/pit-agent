/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachDialogFocus } from './dialogFocus'

describe('attachDialogFocus', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('focuses the first control, closes on Escape, and restores prior focus', async () => {
    const prior = document.createElement('button')
    prior.textContent = 'Prior'
    document.body.appendChild(prior)
    prior.focus()

    const root = document.createElement('div')
    const first = document.createElement('button')
    first.textContent = 'First'
    const second = document.createElement('button')
    second.textContent = 'Second'
    root.append(first, second)
    document.body.appendChild(root)

    const onClose = vi.fn()
    const cleanup = attachDialogFocus(root, onClose)
    expect(document.activeElement).toBe(first)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).toHaveBeenCalledOnce()

    cleanup()
    await Promise.resolve()
    expect(document.activeElement).toBe(prior)
  })

  it('only the topmost stacked dialog handles Escape', () => {
    const lower = document.createElement('div')
    lower.appendChild(Object.assign(document.createElement('button'), { textContent: 'Lower' }))
    const upper = document.createElement('div')
    upper.appendChild(Object.assign(document.createElement('button'), { textContent: 'Upper' }))
    document.body.append(lower, upper)

    const onLower = vi.fn()
    const onUpper = vi.fn()
    const cleanupLower = attachDialogFocus(lower, onLower)
    const cleanupUpper = attachDialogFocus(upper, onUpper)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onUpper).toHaveBeenCalledOnce()
    expect(onLower).not.toHaveBeenCalled()

    cleanupUpper()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onLower).toHaveBeenCalledOnce()

    cleanupLower()
  })
})
