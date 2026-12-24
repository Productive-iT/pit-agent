import { describe, expect, it } from 'vitest'
import {
  SELECTION_EDIT_CONTEXT_CHARS,
  SELECTION_EDIT_MAX_INSTRUCTION_CHARS,
  SELECTION_EDIT_MAX_OUTPUT_CHARS,
  SELECTION_EDIT_MAX_SELECTION_CHARS,
  activeSelectionEditProvider,
  buildSelectionEditMessages,
  canRequestSelectionEdit,
  cleanSelectionEditText,
  resolveSelectionTarget,
  sanitizeSelectionEditRequest,
  selectionEditContext,
  type SelectionRange,
} from './selectionEdit'

const localProvider = { id: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5-coder:7b' }
const remoteProvider = { id: 'groq', baseUrl: 'https://api.groq.com/openai/v1', hasKey: true, model: 'llama-3.3-70b-versatile' }

function settings(over: Record<string, unknown> = {}) {
  return {
    selectionEditEnabled: true,
    selectionEditAllowRemote: false,
    activeProvider: 'ollama',
    providers: [localProvider, remoteProvider],
    ...over,
  }
}

function lineModel(lines: string[]) {
  const value = lines.join('\n')
  const lineStart = (line: number) => {
    let offset = 0
    for (let i = 0; i < line - 1; i++) offset += lines[i].length + 1
    return offset
  }
  return {
    getValue: () => value,
    getLineCount: () => lines.length,
    getLineMaxColumn: (line: number) => (lines[line - 1]?.length ?? 0) + 1,
    getLineContent: (line: number) => lines[line - 1] ?? '',
    getValueInRange: (range: SelectionRange) => value.slice(
      lineStart(range.startLineNumber) + range.startColumn - 1,
      lineStart(range.endLineNumber) + range.endColumn - 1,
    ),
    getPosition: () => ({ lineNumber: 2, column: 3 }),
  }
}

describe('Ctrl+K selection edit rules (#87)', () => {
  it('is off by default and requires the enable flag', () => {
    expect(activeSelectionEditProvider({})).toEqual({ ok: false, reason: 'disabled' })
    expect(activeSelectionEditProvider(settings({ selectionEditEnabled: false }))).toEqual({ ok: false, reason: 'disabled' })
    expect(activeSelectionEditProvider(settings({ activeProvider: 'missing' }))).toEqual({ ok: false, reason: 'no-provider' })
  })

  it('allows loopback providers and blocks remote providers unless the remote opt-in is on', () => {
    expect(activeSelectionEditProvider(settings()).ok).toBe(true)
    expect(activeSelectionEditProvider(settings({ activeProvider: 'lmstudio', providers: [{ id: 'lmstudio', baseUrl: 'http://127.0.0.2:1234/v1', model: 'm' }] })).ok).toBe(true)
    expect(activeSelectionEditProvider(settings({ activeProvider: 'pit_local', providers: [{ id: 'pit_local', model: 'built-in-local' }] })).ok).toBe(true)
    expect(activeSelectionEditProvider(settings({ activeProvider: 'groq' }))).toEqual({ ok: false, reason: 'remote-not-allowed' })
    expect(activeSelectionEditProvider(settings({ activeProvider: 'groq', selectionEditAllowRemote: true })).ok).toBe(true)
    expect(activeSelectionEditProvider(settings({ activeProvider: 'lmstudio', providers: [{ id: 'lmstudio', baseUrl: 'file:///tmp/x', model: 'm' }] }))).toEqual({ ok: false, reason: 'remote-not-allowed' })
    expect(activeSelectionEditProvider(settings({ activeProvider: 'lmstudio', providers: [{ id: 'lmstudio', baseUrl: 'not a url', model: 'm' }] }))).toEqual({ ok: false, reason: 'remote-not-allowed' })
  })

  it('excludes secret-like paths and allows normal source files', () => {
    const allowed = settings()
    for (const path of ['C:/repo/.env', 'C:/repo/.env.local', 'C:/repo/id_rsa', 'C:/repo/cert.pem', 'C:/repo/server.key', 'C:/repo/.ssh/config', 'C:/repo/.aws/credentials', 'C:/repo/db-secret.json', 'C:/repo/password.txt']) {
      expect(canRequestSelectionEdit(allowed, path)).toBe(false)
    }
    expect(canRequestSelectionEdit(allowed, 'C:/repo/src/app.ts')).toBe(true)
    expect(canRequestSelectionEdit(settings({ selectionEditEnabled: false }), 'C:/repo/src/app.ts')).toBe(false)
  })

  it('caps selection, context, and instruction input', () => {
    const selection = 's'.repeat(SELECTION_EDIT_MAX_SELECTION_CHARS + 500)
    const before = `${'b'.repeat(200)}${'x'.repeat(SELECTION_EDIT_CONTEXT_CHARS)}`
    const after = `${'y'.repeat(SELECTION_EDIT_CONTEXT_CHARS)}${'a'.repeat(200)}`
    const instruction = `  ${'i'.repeat(SELECTION_EDIT_MAX_INSTRUCTION_CHARS + 100)}  `
    const clean = sanitizeSelectionEditRequest({ path: 'C:/repo/app.ts', language: 'typescript', selection, before, after, instruction })
    expect(clean.selection).toHaveLength(SELECTION_EDIT_MAX_SELECTION_CHARS)
    expect(clean.before).toHaveLength(SELECTION_EDIT_CONTEXT_CHARS)
    expect(clean.before.startsWith('x')).toBe(true)
    expect(clean.after).toHaveLength(SELECTION_EDIT_CONTEXT_CHARS)
    expect(clean.after.endsWith('y')).toBe(true)
    expect(clean.instruction).toHaveLength(SELECTION_EDIT_MAX_INSTRUCTION_CHARS)
    expect(clean.instruction.startsWith('i')).toBe(true)
    expect(sanitizeSelectionEditRequest({ path: 'x', selection: 'a', before: 'b', after: 'c', instruction: 'do' as any }).language).toBe('plaintext')
  })

  it('sends only the basename and the instruction with the bounded code', () => {
    const messages = buildSelectionEditMessages({
      path: 'C:/workspace/private-folder/src/app.ts',
      language: 'typescript',
      selection: 'const a = 1',
      before: 'const x = 0\n',
      after: '\nconst z = 3',
      instruction: 'rename a to beta',
    })
    expect(messages[0].role).toBe('system')
    expect(messages[1].content).toContain('File: app.ts')
    expect(messages[1].content).not.toContain('private-folder')
    expect(messages[1].content).toContain('rename a to beta')
    expect(messages[1].content).toContain('const a = 1')
  })

  it('cleans fences and caps output at 24,000 chars', () => {
    expect(cleanSelectionEditText('```ts\nconst a = 2\n```')).toBe('const a = 2\n')
    expect(cleanSelectionEditText('<REPLACEMENT>\nconst a = 2\n</REPLACEMENT>')).toBe('const a = 2')
    expect(cleanSelectionEditText('z'.repeat(SELECTION_EDIT_MAX_OUTPUT_CHARS + 50))).toHaveLength(SELECTION_EDIT_MAX_OUTPUT_CHARS)
  })

  it('uses the selection when present and the current line when empty', () => {
    const model = lineModel(['const a = 1', 'const b = 2', 'const c = 3'])
    const selected = resolveSelectionTarget(model, { startLineNumber: 1, startColumn: 1, endLineNumber: 2, endColumn: 12 })
    expect(selected).toEqual({
      mode: 'selection',
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: 2, endColumn: 12 },
      text: 'const a = 1\nconst b = 2',
    })

    const line = resolveSelectionTarget(model, { startLineNumber: 2, startColumn: 4, endLineNumber: 2, endColumn: 4 })
    expect(line).toEqual({
      mode: 'line',
      range: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 12 },
      text: 'const b = 2',
    })

    expect(resolveSelectionTarget(model, null)).toEqual({
      mode: 'line',
      range: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 12 },
      text: 'const b = 2',
    })
    expect(resolveSelectionTarget(null, null)).toBeNull()
  })

  it('extracts capped context before and after the selection', () => {
    const lines = ['a'.repeat(1000), 'b'.repeat(1000), 'selected', 'c'.repeat(1000), 'd'.repeat(1000)]
    const model = lineModel(lines)
    const context = selectionEditContext(model, { startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 9 })
    expect(context.before).toHaveLength(SELECTION_EDIT_CONTEXT_CHARS)
    expect(context.before.endsWith('b'.repeat(500) + '\n')).toBe(true)
    expect(context.after).toHaveLength(SELECTION_EDIT_CONTEXT_CHARS)
    expect(context.after.startsWith('\n' + 'c'.repeat(1000))).toBe(true)
  })
})
