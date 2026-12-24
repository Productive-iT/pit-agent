/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Pure rules for inline ghost-text completions (#86).
 * Shared by the main-process request service and the Monaco provider.
 */

export const INLINE_PREFIX_MAX_CHARS = 4000
export const INLINE_SUFFIX_MAX_CHARS = 2000
export const INLINE_OUTPUT_MAX_CHARS = 600
export const INLINE_OUTPUT_MAX_LINES = 8
export const INLINE_DEBOUNCE_MS = 350
export const INLINE_TIMEOUT_MS = 3000
export const INLINE_MAX_OUTPUT_TOKENS = 96

export type InlineCompletionRequest = {
  requestId: string
  path: string
  language: string
  prefix: string
  suffix: string
}

export type InlineCompletionResult = {
  text: string
  cancelled?: boolean
  error?: string
  model?: string
}

export type InlineProviderInfo = {
  id: string
  baseUrl?: string
  apiKey?: string
  hasKey?: boolean
  model?: string
}

export type InlineSettingsLike = {
  inlineSuggestionsEnabled?: boolean
  inlineSuggestionsAllowRemote?: boolean
  activeProvider?: string
  providers?: InlineProviderInfo[]
}

export type CursorPosition = { lineNumber: number; column: number }

export function cursorOffset(text: string, position: CursorPosition): number {
  const lines = text.split('\n')
  const lineIndex = Math.min(Math.max(position.lineNumber - 1, 0), Math.max(lines.length - 1, 0))
  let offset = 0
  for (let i = 0; i < lineIndex; i++) offset += lines[i].length + 1
  const column = Math.max(position.column - 1, 0)
  return Math.min(text.length, offset + Math.min(column, lines[lineIndex]?.length ?? 0))
}

export function linePrefixAt(prefix: string): string {
  const index = prefix.lastIndexOf('\n')
  return index >= 0 ? prefix.slice(index + 1) : prefix
}

export function baseName(filePath: string): string {
  const normalized = String(filePath || '').replace(/\\/g, '/')
  return normalized.split('/').pop()?.toLowerCase() || ''
}

/** Secret-like files never send context to a model. */
export function isInlineCompletionExcludedPath(filePath: string): boolean {
  const normalized = String(filePath || '').replace(/\\/g, '/').toLowerCase()
  const base = baseName(filePath)
  if (!base) return true
  if (base.startsWith('.env')) return true
  if (/\.(pem|key|p12|pfx|jks|keystore|asc|gpg|ppk)$/.test(base)) return true
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/.test(base)) return true
  if (['.npmrc', '.netrc', '.pypirc', '.git-credentials', '.htpasswd', '.pgpass', 'known_hosts'].includes(base)) return true
  if (/(secret|credential|password|passwd)/.test(base)) return true
  if (/(^|\/)(\.ssh|\.gnupg|\.aws)\//.test(normalized)) return true
  return false
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1') return true
  if (!/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return false
  return host.split('.').every((part) => {
    const value = Number(part)
    return Number.isInteger(value) && value >= 0 && value <= 255
  })
}

/**
 * Local only when the base URL host is loopback (localhost, 127.0.0.0/8, ::1).
 * The provider ID alone counts as local only for the built-in local model (no base URL).
 */
export function isLocalInlineProvider(providerId: string, baseUrl?: string): boolean {
  const raw = String(baseUrl || '').trim()
  if (raw) {
    try {
      const url = new URL(raw)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
      return isLoopbackHost(url.hostname)
    } catch {
      return false
    }
  }
  return String(providerId || '').toLowerCase() === 'pit_local'
}

export function activeInlineProvider(settings: InlineSettingsLike) {
  if (settings.inlineSuggestionsEnabled !== true) return { ok: false as const, reason: 'disabled' as const }
  const provider = settings.providers?.find((item) => item.id === settings.activeProvider)
  if (!provider) return { ok: false as const, reason: 'no-provider' as const }
  const local = isLocalInlineProvider(provider.id, provider.baseUrl)
  if (!local && settings.inlineSuggestionsAllowRemote !== true) {
    return { ok: false as const, reason: 'remote-not-allowed' as const }
  }
  return { ok: true as const, provider, local }
}

export function canRequestInlineCompletion(settings: InlineSettingsLike, filePath: string): boolean {
  if (isInlineCompletionExcludedPath(filePath)) return false
  return activeInlineProvider(settings).ok
}

/** Skip comments and empty lines so ghost text does not fire where it is noise. */
export function shouldSkipPrefix(prefix: string): boolean {
  const line = linePrefixAt(prefix).trimStart()
  if (!line.trim()) return true
  if (line.startsWith('//') || line.startsWith('/*') || line.startsWith('*') || line.startsWith('#')) return true
  return false
}

export function sanitizeInlineContext(prefix: string, suffix: string): { prefix: string; suffix: string } {
  return {
    prefix: String(prefix || '').slice(-INLINE_PREFIX_MAX_CHARS),
    suffix: String(suffix || '').slice(0, INLINE_SUFFIX_MAX_CHARS),
  }
}

/** Strip fences, repeated prefix text, and cap lines and characters. */
export function cleanInlineCompletion(raw: string, prefix = ''): string {
  let text = String(raw || '')
    .replace(/```[a-zA-Z0-9_-]*\r?\n?/g, '')
    .replace(/```/g, '')
    .replace(/^<INSERT_COMPLETION>/i, '')
    .replace(/\r\n/g, '\n')
  const tail = String(prefix || '').slice(-120)
  for (let i = Math.min(text.length, tail.length); i > 8; i--) {
    if (tail.endsWith(text.slice(0, i))) {
      text = text.slice(i)
      break
    }
  }
  text = text.trimEnd()
  const lines = text.split('\n')
  if (lines.length > INLINE_OUTPUT_MAX_LINES) text = lines.slice(0, INLINE_OUTPUT_MAX_LINES).join('\n')
  if (text.length > INLINE_OUTPUT_MAX_CHARS) text = text.slice(0, INLINE_OUTPUT_MAX_CHARS)
  return text
}

export type InlinePromptInput = { path: string; language: string; prefix: string; suffix: string }

export function buildInlineCompletionMessages(input: InlinePromptInput): Array<{ role: 'system' | 'user'; content: string }> {
  const file = baseName(input.path) || 'untitled'
  return [
    {
      role: 'system',
      content: 'You are PIT Agent inline autocomplete. Return only the text to insert at the cursor. No markdown fences. Do not repeat text already before the cursor. Keep the completion short, one line when possible.',
    },
    {
      role: 'user',
      content: [
        `Language: ${input.language || 'plaintext'}`,
        `File: ${file}`,
        '<BEFORE_CURSOR>',
        input.prefix,
        '<AFTER_CURSOR>',
        input.suffix,
        '<INSERT_COMPLETION>',
      ].join('\n'),
    },
  ]
}

export function buildInlineCompletionPrompt(input: InlinePromptInput): string {
  return buildInlineCompletionMessages(input).map((message) => message.content).join('\n\n')
}
