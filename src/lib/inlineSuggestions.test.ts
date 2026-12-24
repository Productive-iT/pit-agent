import { describe, expect, it } from 'vitest'
import {
  INLINE_OUTPUT_MAX_CHARS,
  INLINE_OUTPUT_MAX_LINES,
  INLINE_PREFIX_MAX_CHARS,
  INLINE_SUFFIX_MAX_CHARS,
  activeInlineProvider,
  buildInlineCompletionMessages,
  canRequestInlineCompletion,
  cleanInlineCompletion,
  cursorOffset,
  isInlineCompletionExcludedPath,
  isLocalInlineProvider,
  sanitizeInlineContext,
  shouldSkipPrefix,
} from './inlineSuggestions'

const provider = { id: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKey: 'ollama', model: 'qwen2.5-coder:7b' }
const remoteProvider = { id: 'groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: '', hasKey: true, model: 'llama-3.3-70b-versatile' }

describe('inline suggestion rules (#86)', () => {
  it('defaults off and requires a second opt-in for non-local providers', () => {
    expect(activeInlineProvider({})).toEqual({ ok: false, reason: 'disabled' })
    expect(activeInlineProvider({ inlineSuggestionsEnabled: false, activeProvider: 'ollama', providers: [provider] })).toEqual({ ok: false, reason: 'disabled' })
    expect(activeInlineProvider({ inlineSuggestionsEnabled: true, inlineSuggestionsAllowRemote: false, activeProvider: 'groq', providers: [remoteProvider] }))
      .toEqual({ ok: false, reason: 'remote-not-allowed' })
    expect(activeInlineProvider({ inlineSuggestionsEnabled: true, inlineSuggestionsAllowRemote: false, activeProvider: 'ollama', providers: [provider] }).ok).toBe(true)
    expect(activeInlineProvider({ inlineSuggestionsEnabled: true, inlineSuggestionsAllowRemote: true, activeProvider: 'groq', providers: [remoteProvider] }).ok).toBe(true)
  })

  it('treats only loopback base URLs and the built-in local model as local', () => {
    expect(isLocalInlineProvider('ollama', 'http://localhost:11434/v1')).toBe(true)
    expect(isLocalInlineProvider('lmstudio', 'http://127.0.0.1:1234/v1')).toBe(true)
    expect(isLocalInlineProvider('llamacpp', 'http://[::1]:8080/v1')).toBe(true)
    expect(isLocalInlineProvider('custom_openai', 'http://127.0.0.2:1234/v1')).toBe(true)
    expect(isLocalInlineProvider('custom_openai', 'http://127.255.0.9:1234/v1')).toBe(true)
    expect(isLocalInlineProvider('pit_local', undefined)).toBe(true)
    expect(isLocalInlineProvider('pit_local', '')).toBe(true)
    for (const id of ['ollama', 'lmstudio', 'llamacpp']) {
      expect(isLocalInlineProvider(id, 'http://192.168.1.5:11434/v1'), id).toBe(false)
      expect(isLocalInlineProvider(id, 'https://x.example.com/v1'), id).toBe(false)
      expect(isLocalInlineProvider(id, ''), id).toBe(false)
      expect(isLocalInlineProvider(id, undefined), id).toBe(false)
    }
    expect(isLocalInlineProvider('custom_openai', 'http://0.0.0.0:1234/v1')).toBe(false)
    expect(isLocalInlineProvider('groq', 'https://api.groq.com/openai/v1')).toBe(false)
    expect(isLocalInlineProvider('groq', 'http://localhost.evil.test/v1')).toBe(false)
    expect(isLocalInlineProvider('groq', 'not a url')).toBe(false)
    expect(isLocalInlineProvider('groq', 'ftp://localhost/v1')).toBe(false)
  })

  it('blocks LAN and public base URLs for built-in local IDs until the remote opt-in', () => {
    for (const baseUrl of ['http://192.168.1.5:11434/v1', 'https://x.example.com/v1']) {
      for (const id of ['ollama', 'lmstudio', 'llamacpp']) {
        const provider = { id, baseUrl, model: 'm' }
        expect(activeInlineProvider({ inlineSuggestionsEnabled: true, activeProvider: id, providers: [provider] }))
          .toEqual({ ok: false, reason: 'remote-not-allowed' })
        expect(activeInlineProvider({ inlineSuggestionsEnabled: true, inlineSuggestionsAllowRemote: true, activeProvider: id, providers: [provider] }).ok).toBe(true)
      }
    }
    expect(activeInlineProvider({ inlineSuggestionsEnabled: true, activeProvider: 'lmstudio', providers: [{ id: 'lmstudio', baseUrl: 'http://127.0.0.2:1234/v1', model: 'm' }] }).ok).toBe(true)
  })

  it('excludes secret-like files and folders', () => {
    for (const path of [
      'C:/repo/.env', 'C:/repo/.env.local', 'C:/repo/config/.env.production', 'C:/repo/server.pem',
      'C:/repo/private.key', 'C:/repo/cert.p12', 'C:/repo/id_rsa', 'C:/repo/id_ed25519.pub',
      'C:/repo/.npmrc', 'C:/repo/.netrc', 'C:/repo/credentials.json', 'C:/repo/secrets.yaml',
      'C:/repo/.ssh/config', 'C:/repo/.aws/credentials', 'C:/repo/my-password.txt',
    ]) {
      expect(isInlineCompletionExcludedPath(path), path).toBe(true)
    }
    for (const path of ['C:/repo/src/app.ts', 'C:/repo/README.md', 'C:/repo/src/keyboard.ts', 'C:/repo/.gitignore']) {
      expect(isInlineCompletionExcludedPath(path), path).toBe(false)
    }
    expect(canRequestInlineCompletion({ inlineSuggestionsEnabled: true, activeProvider: 'ollama', providers: [provider] }, 'C:/repo/.env')).toBe(false)
    expect(canRequestInlineCompletion({ inlineSuggestionsEnabled: true, activeProvider: 'ollama', providers: [provider] }, 'C:/repo/src/app.ts')).toBe(true)
  })

  it('caps context and keeps the text nearest the cursor', () => {
    const prefix = 'a'.repeat(5000)
    const suffix = 'b'.repeat(3000)
    const context = sanitizeInlineContext(prefix, suffix)
    expect(context.prefix).toHaveLength(INLINE_PREFIX_MAX_CHARS)
    expect(context.prefix.endsWith('a')).toBe(true)
    expect(context.suffix).toHaveLength(INLINE_SUFFIX_MAX_CHARS)
    expect(context.suffix.startsWith('b')).toBe(true)
  })

  it('cleans fences, repeated prefix text, and output size', () => {
    expect(cleanInlineCompletion('```ts\nld()\n```', 'const a = 1; a.ad')).toBe('ld()')
    expect(cleanInlineCompletion('<INSERT_COMPLETION>return total', '')).toBe('return total')
    expect(cleanInlineCompletion('const total = 1', 'const total')).toBe(' = 1')
    expect(cleanInlineCompletion('a'.repeat(900), '').length).toBe(INLINE_OUTPUT_MAX_CHARS)
    expect(cleanInlineCompletion('x\n'.repeat(20), '').split('\n')).toHaveLength(INLINE_OUTPUT_MAX_LINES)
    expect(cleanInlineCompletion('   ', '')).toBe('')
  })

  it('maps cursor positions to offsets and skips comments or blank lines', () => {
    const text = 'const a = 1\nconst b = 2'
    expect(cursorOffset(text, { lineNumber: 1, column: 7 })).toBe(6)
    expect(cursorOffset(text, { lineNumber: 2, column: 7 })).toBe(18)
    expect(cursorOffset(text, { lineNumber: 99, column: 999 })).toBe(text.length)
    expect(shouldSkipPrefix('const a')).toBe(false)
    expect(shouldSkipPrefix('const a\n')).toBe(true)
    expect(shouldSkipPrefix('  // explain')).toBe(true)
    expect(shouldSkipPrefix('/* block')).toBe(true)
    expect(shouldSkipPrefix('# python comment')).toBe(true)
  })

  it('builds a prompt with only the file base name and cursor markers', () => {
    const messages = buildInlineCompletionMessages({ path: 'C:/repo/private/app.ts', language: 'typescript', prefix: 'const a = ', suffix: '1' })
    expect(messages[0].role).toBe('system')
    expect(messages[0].content).toMatch(/only the text to insert/i)
    expect(messages[1].role).toBe('user')
    expect(messages[1].content).toContain('File: app.ts')
    expect(messages[1].content).not.toContain('C:/repo')
    expect(messages[1].content).toContain('<BEFORE_CURSOR>\nconst a = \n<AFTER_CURSOR>\n1\n<INSERT_COMPLETION>')
  })
})
