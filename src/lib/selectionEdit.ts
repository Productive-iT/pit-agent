/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Pure rules for Ctrl+K selection edits with diff preview (#87).
 * Shared by the main-process service and the renderer.
 * Locality, path exclusions, and basename-only context reuse #86 helpers.
 */
import { baseName, isInlineCompletionExcludedPath, isLocalInlineProvider } from './inlineSuggestions'

export const SELECTION_EDIT_MAX_SELECTION_CHARS = 12000
export const SELECTION_EDIT_CONTEXT_CHARS = 1500
export const SELECTION_EDIT_MAX_INSTRUCTION_CHARS = 2000
export const SELECTION_EDIT_MAX_OUTPUT_CHARS = 24000
export const SELECTION_EDIT_TIMEOUT_MS = 60000
export const SELECTION_EDIT_MAX_OUTPUT_TOKENS = 2048

export type SelectionEditProviderInfo = {
  id: string
  baseUrl?: string
  apiKey?: string
  hasKey?: boolean
  model?: string
}

export type SelectionEditSettingsLike = {
  selectionEditEnabled?: boolean
  selectionEditAllowRemote?: boolean
  activeProvider?: string
  providers?: SelectionEditProviderInfo[]
}

export type SelectionEditRequest = {
  path: string
  language: string
  selection: string
  before: string
  after: string
  instruction: string
}

export type SelectionEditStreamEvent =
  | { requestId: string; type: 'chunk'; text: string }
  | { requestId: string; type: 'done'; text: string; model?: string }
  | { requestId: string; type: 'cancelled' }
  | { requestId: string; type: 'error'; error: string }

export type SelectionRange = {
  startLineNumber: number
  startColumn: number
  endLineNumber: number
  endColumn: number
}

export function activeSelectionEditProvider(settings: SelectionEditSettingsLike) {
  if (settings.selectionEditEnabled !== true) return { ok: false as const, reason: 'disabled' as const }
  const provider = settings.providers?.find((item) => item.id === settings.activeProvider)
  if (!provider) return { ok: false as const, reason: 'no-provider' as const }
  const local = isLocalInlineProvider(provider.id, provider.baseUrl)
  if (!local && settings.selectionEditAllowRemote !== true) {
    return { ok: false as const, reason: 'remote-not-allowed' as const }
  }
  return { ok: true as const, provider, local }
}

export function canRequestSelectionEdit(settings: SelectionEditSettingsLike, filePath: string): boolean {
  if (isInlineCompletionExcludedPath(filePath)) return false
  return activeSelectionEditProvider(settings).ok
}

export function sanitizeSelectionEditRequest(raw: Partial<SelectionEditRequest> | null | undefined): SelectionEditRequest {
  const clean = (value: unknown) => (typeof value === 'string' ? value : '')
  const selection = clean(raw?.selection).slice(0, SELECTION_EDIT_MAX_SELECTION_CHARS)
  const rawBefore = clean(raw?.before)
  const before = rawBefore.length > SELECTION_EDIT_CONTEXT_CHARS ? rawBefore.slice(-SELECTION_EDIT_CONTEXT_CHARS) : rawBefore
  const after = clean(raw?.after).slice(0, SELECTION_EDIT_CONTEXT_CHARS)
  const instruction = clean(raw?.instruction).trim().slice(0, SELECTION_EDIT_MAX_INSTRUCTION_CHARS)
  const language = clean(raw?.language).slice(0, 40) || 'plaintext'
  return { path: clean(raw?.path), language, selection, before, after, instruction }
}

export type SelectionEditPromptInput = SelectionEditRequest

export function buildSelectionEditMessages(input: SelectionEditPromptInput): Array<{ role: 'system' | 'user'; content: string }> {
  const file = baseName(input.path) || 'untitled'
  return [
    {
      role: 'system',
      content: 'You are PIT Agent selection edit. Rewrite the selected code to follow the instruction. Return only the replacement text for the selection. No markdown fences. No explanations.',
    },
    {
      role: 'user',
      content: [
        `Language: ${input.language || 'plaintext'}`,
        `File: ${file}`,
        `<INSTRUCTION>\n${input.instruction.trim()}\n</INSTRUCTION>`,
        `<CONTEXT_BEFORE>\n${input.before}\n</CONTEXT_BEFORE>`,
        `<SELECTION>\n${input.selection}\n</SELECTION>`,
        `<CONTEXT_AFTER>\n${input.after}\n</CONTEXT_AFTER>`,
        '<REPLACEMENT>',
      ].join('\n'),
    },
  ]
}

export function buildSelectionEditPrompt(input: SelectionEditPromptInput): string {
  return buildSelectionEditMessages(input).map((message) => message.content).join('\n\n')
}

/** Strip code fences and any echoed replacement marker, then cap the output. */
export function cleanSelectionEditText(raw: string): string {
  let text = String(raw || '')
    .replace(/```[a-zA-Z0-9_-]*\r?\n?/g, '')
    .replace(/```/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/^<REPLACEMENT>\r?\n?/i, '')
    .replace(/\r?\n?<\/REPLACEMENT>\s*$/i, '')
  if (text.length > SELECTION_EDIT_MAX_OUTPUT_CHARS) text = text.slice(0, SELECTION_EDIT_MAX_OUTPUT_CHARS)
  return text
}

export type SelectionTarget = {
  mode: 'selection' | 'line'
  range: SelectionRange
  text: string
}

type SelectionModelLike = {
  getValue?: () => string
  getLineCount?: () => number
  getLineMaxColumn?: (line: number) => number
  getLineContent?: (line: number) => string
  getValueInRange?: (range: SelectionRange) => string
  getPosition?: () => { lineNumber: number; column: number } | null
}

/**
 * Use the editor selection when it is not empty. With no selection, edit the
 * current line so Ctrl+K still works at a cursor.
 */
export function resolveSelectionTarget(model: SelectionModelLike | null | undefined, selection: SelectionRange | null | undefined): SelectionTarget | null {
  if (!model || (typeof model.getValue !== 'function' && typeof model.getValueInRange !== 'function')) return null
  const lineCount = Math.max(1, Number(model.getLineCount?.() ?? 1))
  const clampLine = (value: number | undefined) => Math.min(Math.max(1, Math.floor(Number(value) || 1)), lineCount)
  const hasSelection = !!selection
    && typeof selection.startLineNumber === 'number'
    && typeof selection.endLineNumber === 'number'
    && (selection.startLineNumber !== selection.endLineNumber || selection.startColumn !== selection.endColumn)
    && !(selection.startLineNumber > selection.endLineNumber)
  if (hasSelection) {
    const range: SelectionRange = {
      startLineNumber: clampLine(selection!.startLineNumber),
      startColumn: Math.max(1, Math.floor(Number(selection!.startColumn) || 1)),
      endLineNumber: clampLine(selection!.endLineNumber),
      endColumn: Math.max(1, Math.floor(Number(selection!.endColumn) || 1)),
    }
    const text = typeof model.getValueInRange === 'function' ? String(model.getValueInRange(range) ?? '') : ''
    return { mode: 'selection', range, text }
  }
  const position = selection?.startLineNumber ?? (typeof model.getPosition === 'function' ? model.getPosition()?.lineNumber : 1)
  const line = clampLine(position)
  const maxColumn = Math.max(1, Number(model.getLineMaxColumn?.(line) ?? 1))
  const range: SelectionRange = { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: maxColumn }
  const text = typeof model.getLineContent === 'function'
    ? String(model.getLineContent(line) ?? '')
    : (typeof model.getValueInRange === 'function' ? String(model.getValueInRange(range) ?? '') : '')
  return { mode: 'line', range, text }
}

export function selectionEditContext(model: SelectionModelLike | null | undefined, range: SelectionRange): { before: string; after: string } {
  if (!model || typeof model.getValueInRange !== 'function') return { before: '', after: '' }
  const lineCount = Math.max(1, Number(model.getLineCount?.() ?? 1))
  const lastColumn = Math.max(1, Number(model.getLineMaxColumn?.(lineCount) ?? 1))
  const read = (target: SelectionRange) => String(model.getValueInRange!(target) ?? '')
  const before = read({ startLineNumber: 1, startColumn: 1, endLineNumber: range.startLineNumber, endColumn: range.startColumn })
  const after = read({ startLineNumber: range.endLineNumber, startColumn: range.endColumn, endLineNumber: lineCount, endColumn: lastColumn })
  return {
    before: before.slice(-SELECTION_EDIT_CONTEXT_CHARS),
    after: after.slice(0, SELECTION_EDIT_CONTEXT_CHARS),
  }
}
