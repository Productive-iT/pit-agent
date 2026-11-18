/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** Focus the first focusable control, trap Tab inside root, Escape closes, restore focus on cleanup. */
export function attachDialogFocus(
  root: HTMLElement | null,
  onClose: () => void,
  restoreTo?: HTMLElement | null,
): () => void {
  if (!root) return () => {}
  const previouslyFocused =
    restoreTo || (document.activeElement instanceof HTMLElement ? document.activeElement : null)
  const focusables = () =>
    [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
      const style = window.getComputedStyle(el)
      return style.visibility !== 'hidden' && style.display !== 'none'
    })
  const first = focusables()[0]
  first?.focus()

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key !== 'Tab') return
    const items = focusables()
    if (items.length === 0) return
    const head = items[0]
    const tail = items[items.length - 1]
    if (event.shiftKey && document.activeElement === head) {
      event.preventDefault()
      tail.focus()
    } else if (!event.shiftKey && document.activeElement === tail) {
      event.preventDefault()
      head.focus()
    }
  }

  window.addEventListener('keydown', onKeyDown)
  return () => {
    window.removeEventListener('keydown', onKeyDown)
    // Defer restore so React can unmount the dialog first without stealing focus.
    queueMicrotask(() => previouslyFocused?.focus?.())
  }
}
