/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Main-process inline ghost-text completion service (#86).
 * Loads settings and keys in main, applies caps and file exclusions,
 * and supports per-request cancellation scoped by sender window.
 */
import {
  INLINE_MAX_OUTPUT_TOKENS,
  INLINE_TIMEOUT_MS,
  activeInlineProvider,
  buildInlineCompletionMessages,
  buildInlineCompletionPrompt,
  cleanInlineCompletion,
  isInlineCompletionExcludedPath,
  sanitizeInlineContext,
  shouldSkipPrefix,
  type InlineCompletionRequest,
  type InlineCompletionResult,
  type InlinePromptInput,
  type InlineProviderInfo,
  type InlineSettingsLike,
} from '../src/lib/inlineSuggestions'

export type InlineCompletionSenderId = string | number | undefined

export type InlineCompletionDeps = {
  loadSettings: () => Promise<InlineSettingsLike>
  resolveApiKey: (providerId: string, apiKey: string) => Promise<string>
  fetchImpl?: typeof fetch
  chatLocal?: (prompt: string, options?: { signal?: AbortSignal; maxTokens?: number }) => Promise<string>
  timeoutMs?: number
}

function redactKey(text: string, apiKey: string): string {
  return apiKey && apiKey.length >= 8 ? text.split(apiKey).join('[redacted]') : text
}

function trimBase(baseUrl: string): string {
  return String(baseUrl || '').replace(/\/+$/, '')
}

function controllerKey(requestId: string, senderId?: InlineCompletionSenderId): string {
  return `${senderId ?? 'local'}::${requestId}`
}

export function createInlineCompletionService(deps: InlineCompletionDeps) {
  const fetchImpl = deps.fetchImpl ?? fetch
  const timeoutMs = deps.timeoutMs ?? INLINE_TIMEOUT_MS
  const controllers = new Map<string, AbortController>()

  const cancel = (requestId: string, senderId?: InlineCompletionSenderId): boolean => {
    const key = controllerKey(requestId, senderId)
    const controller = controllers.get(key)
    if (!controller) return false
    controllers.delete(key)
    controller.abort()
    return true
  }

  const requestOpenAi = async (provider: InlineProviderInfo, apiKey: string, input: InlinePromptInput, signal: AbortSignal): Promise<string> => {
    const response = await fetchImpl(`${trimBase(provider.baseUrl || '')}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: provider.model,
        messages: buildInlineCompletionMessages(input),
        max_tokens: INLINE_MAX_OUTPUT_TOKENS,
        temperature: 0.12,
        stream: false,
      }),
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(`Provider error (${response.status}): ${redactKey(body.slice(0, 300), apiKey)}`)
    }
    const data: any = await response.json()
    if (data?.error) throw new Error(redactKey(String(data.error.message || JSON.stringify(data.error)), apiKey))
    return String(data?.choices?.[0]?.message?.content || '')
  }

  const requestAnthropic = async (provider: InlineProviderInfo, apiKey: string, input: InlinePromptInput, signal: AbortSignal): Promise<string> => {
    const messages = buildInlineCompletionMessages(input)
    const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n')
    const response = await fetchImpl(`${trimBase(provider.baseUrl || '')}/v1/messages`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: provider.model,
        max_tokens: INLINE_MAX_OUTPUT_TOKENS,
        temperature: 0.12,
        stream: false,
        system,
        messages: messages
          .filter((message) => message.role !== 'system')
          .map((message) => ({ role: 'user', content: message.content })),
      }),
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(`Provider error (${response.status}): ${redactKey(body.slice(0, 300), apiKey)}`)
    }
    const data: any = await response.json()
    if (data?.error) throw new Error(redactKey(String(data.error.message || JSON.stringify(data.error)), apiKey))
    return String(data?.content?.[0]?.text || '')
  }

  const complete = async (rawRequest: InlineCompletionRequest, senderId?: InlineCompletionSenderId): Promise<InlineCompletionResult> => {
    const requestId = typeof rawRequest?.requestId === 'string' ? rawRequest.requestId.trim().slice(0, 80) : ''
    if (!requestId) return { text: '' }
    cancel(requestId, senderId)

    const path = typeof rawRequest?.path === 'string' ? rawRequest.path : ''
    const language = typeof rawRequest?.language === 'string' ? rawRequest.language.slice(0, 40) : 'plaintext'
    const rawPrefix = typeof rawRequest?.prefix === 'string' ? rawRequest.prefix : ''
    const rawSuffix = typeof rawRequest?.suffix === 'string' ? rawRequest.suffix : ''

    if (isInlineCompletionExcludedPath(path)) return { text: '' }
    const settings = await Promise.resolve(deps.loadSettings()).catch(() => ({} as InlineSettingsLike))
    const gate = activeInlineProvider(settings || {})
    if (!gate.ok) return { text: '' }
    const provider = gate.provider
    if (provider.id !== 'pit_local' && !String(provider.baseUrl || '').trim()) return { text: '' }

    const context = sanitizeInlineContext(rawPrefix, rawSuffix)
    if (!context.prefix.trim() || shouldSkipPrefix(context.prefix)) return { text: '' }
    const input: InlinePromptInput = { path, language, prefix: context.prefix, suffix: context.suffix }
    if (provider.id === 'pit_local' && !deps.chatLocal) return { text: '' }

    const key = controllerKey(requestId, senderId)
    const controller = new AbortController()
    controllers.set(key, controller)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    let apiKey = ''
    try {
      if (provider.id === 'pit_local') {
        const raw = await deps.chatLocal!(buildInlineCompletionPrompt(input), { signal: controller.signal, maxTokens: INLINE_MAX_OUTPUT_TOKENS })
        if (controller.signal.aborted) return timedOut ? { text: '', error: 'timeout' } : { text: '', cancelled: true }
        return { text: cleanInlineCompletion(raw, context.prefix), model: provider.model }
      }

      apiKey = await deps.resolveApiKey(provider.id, provider.apiKey || '').catch(() => '')
      if (!gate.local && !apiKey) return { text: '' }

      const raw = provider.id === 'anthropic'
        ? await requestAnthropic(provider, apiKey, input, controller.signal)
        : await requestOpenAi(provider, apiKey, input, controller.signal)
      if (controller.signal.aborted) return timedOut ? { text: '', error: 'timeout' } : { text: '', cancelled: true }
      return { text: cleanInlineCompletion(raw, context.prefix), model: provider.model }
    } catch (error: any) {
      if (controller.signal.aborted || error?.name === 'AbortError') {
        return timedOut ? { text: '', error: 'timeout' } : { text: '', cancelled: true }
      }
      return { text: '', error: redactKey(String(error?.message || error || 'Inline completion failed.'), apiKey).slice(0, 300) }
    } finally {
      clearTimeout(timer)
      if (controllers.get(key) === controller) controllers.delete(key)
    }
  }

  return { complete, cancel, activeCount: () => controllers.size }
}
