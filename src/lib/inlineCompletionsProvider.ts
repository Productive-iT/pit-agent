/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Monaco inline completion provider logic (#86).
 * Debounces requests, sends capped context, and cancels stale requests.
 */
import {
  INLINE_DEBOUNCE_MS,
  activeInlineProvider,
  cleanInlineCompletion,
  cursorOffset,
  isInlineCompletionExcludedPath,
  sanitizeInlineContext,
  shouldSkipPrefix,
  type CursorPosition,
  type InlineCompletionRequest,
  type InlineCompletionResult,
  type InlineSettingsLike,
} from './inlineSuggestions'

export type InlineProviderDeps = {
  getSettings: () => InlineSettingsLike
  complete: (request: InlineCompletionRequest) => Promise<InlineCompletionResult>
  cancel?: (requestId: string) => void
  getPath?: (model: unknown) => string | undefined
  debounceMs?: number
}

export type InlineCancellationToken = {
  isCancellationRequested?: boolean
  onCancellationRequested?: (callback: () => void) => { dispose?: () => void } | void
}

export type InlineCompletionList = {
  items: Array<{ insertText: string; range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number } }>
}

export type InlineCompletionsSource = {
  provideInlineCompletions: (
    model: unknown,
    position: CursorPosition,
    context?: unknown,
    token?: InlineCancellationToken
  ) => Promise<InlineCompletionList | null>
  cancelActive: () => void
}

export function inlineModelPath(model: any): string {
  const uri = model?.uri
  if (typeof uri?.path === 'string' && uri.path) return uri.path
  if (typeof uri?.fsPath === 'string' && uri.fsPath) return uri.fsPath
  if (typeof uri?.authority === 'string' && uri.authority) {
    try {
      return decodeURIComponent(uri.authority)
    } catch {
      return uri.authority
    }
  }
  return ''
}

function nextInlineRequestId(counter: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `inline-${counter}-${Date.now()}`
}

export function createInlineCompletionsSource(deps: InlineProviderDeps): InlineCompletionsSource {
  let counter = 0
  let active: { requestId: string; cancelled: boolean; sent: boolean; timer: ReturnType<typeof setTimeout> | null; wake: (() => void) | null } | null = null

  const cancelActive = () => {
    if (!active) return
    const current = active
    current.cancelled = true
    active = null
    if (current.timer) clearTimeout(current.timer)
    current.wake?.()
    if (current.sent) deps.cancel?.(current.requestId)
  }

  const provideInlineCompletions = async (
    model: unknown,
    position: CursorPosition,
    _context?: unknown,
    token?: InlineCancellationToken
  ): Promise<InlineCompletionList | null> => {
    cancelActive()
    const filePath = deps.getPath?.(model) || inlineModelPath(model)
    if (!filePath || isInlineCompletionExcludedPath(filePath)) return null
    if (!activeInlineProvider(deps.getSettings()).ok) return null

    const text = typeof (model as any)?.getValue === 'function' ? String((model as any).getValue() ?? '') : ''
    const offset = cursorOffset(text, position)
    if (offset <= 0) return null
    const prefix = text.slice(0, offset)
    if (shouldSkipPrefix(prefix)) return null
    const context = sanitizeInlineContext(prefix, text.slice(offset))
    if (!context.prefix.trim() || shouldSkipPrefix(context.prefix)) return null
    const language = typeof (model as any)?.getLanguageId === 'function' ? String((model as any).getLanguageId() || 'plaintext') : 'plaintext'

    const requestId = nextInlineRequestId(++counter)
    const entry: { requestId: string; cancelled: boolean; sent: boolean; timer: ReturnType<typeof setTimeout> | null; wake: (() => void) | null } = {
      requestId,
      cancelled: false,
      sent: false,
      timer: null,
      wake: null,
    }
    active = entry
    const cancellation = token?.onCancellationRequested?.(() => {
      if (active === entry) cancelActive()
    })
    try {
      await new Promise<void>((resolve) => {
        entry.wake = resolve
        entry.timer = setTimeout(resolve, deps.debounceMs ?? INLINE_DEBOUNCE_MS)
      })
      entry.timer = null
      if (entry.cancelled || token?.isCancellationRequested) return null
      entry.sent = true
      const result = await deps.complete({ requestId, path: filePath, language, prefix: context.prefix, suffix: context.suffix })
      if (entry.cancelled || token?.isCancellationRequested) return null
      if (result?.cancelled) return null
      const cleaned = cleanInlineCompletion(result?.text || '', context.prefix)
      if (!cleaned) return null
      return {
        items: [{
          insertText: cleaned,
          range: {
            startLineNumber: position.lineNumber,
            startColumn: position.column,
            endLineNumber: position.lineNumber,
            endColumn: position.column,
          },
        }],
      }
    } catch {
      return null
    } finally {
      if (entry.timer) clearTimeout(entry.timer)
      if (typeof cancellation === 'object' && cancellation && typeof cancellation.dispose === 'function') cancellation.dispose()
      if (active === entry) active = null
    }
  }

  return { provideInlineCompletions, cancelActive }
}
