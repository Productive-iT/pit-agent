/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

type DialogEntry = { root: HTMLElement; onClose: () => void }

/** Stack of open dialogs so only the topmost handles Escape / Tab trapping. */
const dialogStack: DialogEntry[] = []

function isTopDialog(entry: DialogEntry): boolean {
  return dialogStack[dialogStack.length - 1] === entry
}

export type AttachDialogFocusOptions = {
  /** When false, cleanup does not move focus back (e.g. outside-click dismiss). Default true. */
  restoreOnCleanup?: () => boolean
}

/** Focus the first focusable control, trap Tab inside root, Escape closes, restore focus on cleanup. */
export function attachDialogFocus(
  root: HTMLElement | null,
  onClose: () => void,
  restoreTo?: HTMLElement | null,
  options?: AttachDialogFocusOptions,
): () => void {
  if (!root) return () => {}
  const previouslyFocused =
    restoreTo || (document.activeElement instanceof HTMLElement ? document.activeElement : null)
  const entry: DialogEntry = { root, onClose }
  dialogStack.push(entry)

  const focusables = () =>
    [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
      const style = window.getComputedStyle(el)
      return style.visibility !== 'hidden' && style.display !== 'none'
    })
  const first = focusables()[0]
  first?.focus()

  const onKeyDown = (event: KeyboardEvent) => {
    if (!isTopDialog(entry)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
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

  // Capture so a lower dialog's bubble listener cannot also see Escape.
  window.addEventListener('keydown', onKeyDown, true)
  return () => {
    const index = dialogStack.lastIndexOf(entry)
    if (index >= 0) dialogStack.splice(index, 1)
    window.removeEventListener('keydown', onKeyDown, true)
    const shouldRestore = options?.restoreOnCleanup ? options.restoreOnCleanup() : true
    // Defer restore so React can unmount the dialog first without stealing focus.
    if (shouldRestore) queueMicrotask(() => previouslyFocused?.focus?.())
  }
}
