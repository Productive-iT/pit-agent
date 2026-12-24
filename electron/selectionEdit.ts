/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Main-process Ctrl+K selection edit service with streaming (#87).
 * Loads settings and keys in main, applies caps and file exclusions, streams
 * chunks to the sender window only, and supports per-request cancel by sender.
 */
import { randomUUID } from 'node:crypto'
import {
  SELECTION_EDIT_MAX_OUTPUT_CHARS,
  SELECTION_EDIT_MAX_OUTPUT_TOKENS,
  SELECTION_EDIT_TIMEOUT_MS,
  activeSelectionEditProvider,
  buildSelectionEditMessages,
  buildSelectionEditPrompt,
  cleanSelectionEditText,
  sanitizeSelectionEditRequest,
  type SelectionEditProviderInfo,
  type SelectionEditRequest,
  type SelectionEditSettingsLike,
  type SelectionEditStreamEvent,
} from '../src/lib/selectionEdit'
import { isInlineCompletionExcludedPath } from '../src/lib/inlineSuggestions'

export const SELECTION_EDIT_STREAM_CHANNEL = 'ai:selectionEditStream'

/** A window sender: events go back to this window only. */
export type SelectionEditSender = {
  id?: string | number
  send: (channel: string, event: SelectionEditStreamEvent) => void
}

export type SelectionEditDeps = {
  loadSettings: () => Promise<SelectionEditSettingsLike>
  resolveApiKey: (providerId: string, apiKey: string) => Promise<string>
  fetchImpl?: typeof fetch
  chatLocal?: (prompt: string, options?: { signal?: AbortSignal; maxTokens?: number; onChunk?: (text: string) => void }) => Promise<string>
  timeoutMs?: number
  randomId?: () => string
}

function redactKey(text: string, apiKey: string): string {
  return apiKey && apiKey.length >= 8 ? text.split(apiKey).join('[redacted]') : text
}

function trimBase(baseUrl: string): string {
  return String(baseUrl || '').replace(/\/+$/, '')
}

async function readSse(
  body: ReadableStream<Uint8Array>,
  extract: (parsed: any) => string | undefined,
  onToken: (token: string) => void,
): Promise<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  const handleLine = (line: string) => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) return
    const data = trimmed.slice(5).trim()
    if (!data || data === '[DONE]') return
    try {
      const token = extract(JSON.parse(data))
      if (token) {
        full += token
        onToken(token)
      }
    } catch {
      // The provider can split JSON across reads; keep the rest for the next chunk.
    }
  }
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() || ''
    for (const line of lines) handleLine(line)
  }
  // The stream can end without a trailing newline; process the last line once.
  buffer += decoder.decode()
  if (buffer.trim()) handleLine(buffer)
  return full
}

export function createSelectionEditService(deps: SelectionEditDeps) {
  const fetchImpl = deps.fetchImpl ?? fetch
  const timeoutMs = deps.timeoutMs ?? SELECTION_EDIT_TIMEOUT_MS
  const newId = deps.randomId ?? (() => randomUUID())
  const controllers = new Map<string, AbortController>()

  const keyFor = (requestId: string, senderId?: SelectionEditSender['id']) => `${senderId ?? 'local'}::${requestId}`

  const emit = (sender: SelectionEditSender, event: SelectionEditStreamEvent) => {
    try {
      if (typeof sender?.send === 'function') sender.send(SELECTION_EDIT_STREAM_CHANNEL, event)
    } catch {
      // The sender window closed; nothing to send.
    }
  }

  const cancel = (requestId: string, senderId?: SelectionEditSender['id']): boolean => {
    if (typeof requestId !== 'string' || !requestId.trim()) return false
    const key = keyFor(requestId.trim(), senderId)
    const controller = controllers.get(key)
    if (!controller) return false
    controllers.delete(key)
    controller.abort()
    return true
  }

  const requestOpenAi = async (
    provider: SelectionEditProviderInfo,
    apiKey: string,
    input: SelectionEditRequest,
    signal: AbortSignal,
    onToken: (token: string) => void,
  ): Promise<string> => {
    const response = await fetchImpl(`${trimBase(provider.baseUrl || '')}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: provider.model,
        messages: buildSelectionEditMessages(input),
        max_tokens: SELECTION_EDIT_MAX_OUTPUT_TOKENS,
        temperature: 0.1,
        stream: true,
      }),
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(`Provider error (${response.status}): ${redactKey(body.slice(0, 300), apiKey)}`)
    }
    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase()
    if (response.body && contentType.includes('text/event-stream')) {
      return readSse(response.body, (parsed) => parsed?.choices?.[0]?.delta?.content, onToken)
    }
    const data: any = await response.json()
    if (data?.error) throw new Error(redactKey(String(data.error.message || JSON.stringify(data.error)), apiKey))
    const text = String(data?.choices?.[0]?.message?.content || '')
    if (text) onToken(text)
    return text
  }

  const requestAnthropic = async (
    provider: SelectionEditProviderInfo,
    apiKey: string,
    input: SelectionEditRequest,
    signal: AbortSignal,
    onToken: (token: string) => void,
  ): Promise<string> => {
    const messages = buildSelectionEditMessages(input)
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
        max_tokens: SELECTION_EDIT_MAX_OUTPUT_TOKENS,
        temperature: 0.1,
        stream: true,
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
    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase()
    if (response.body && contentType.includes('text/event-stream')) {
      return readSse(response.body, (parsed) => parsed?.type === 'content_block_delta' ? parsed?.delta?.text : undefined, onToken)
    }
    const data: any = await response.json()
    if (data?.error) throw new Error(redactKey(String(data.error.message || JSON.stringify(data.error)), apiKey))
    const text = String(data?.content?.[0]?.text || '')
    if (text) onToken(text)
    return text
  }

  const run = async (
    requestId: string,
    key: string,
    input: SelectionEditRequest,
    sender: SelectionEditSender,
    controller: AbortController,
    state: { timedOut: boolean },
  ): Promise<void> => {
    let apiKey = ''
    let rawText = ''
    const finishAborted = () => {
      if (controller.signal.aborted) {
        if (state.timedOut) emit(sender, { requestId, type: 'error', error: 'Selection edit timed out.' })
        else emit(sender, { requestId, type: 'cancelled' })
        return true
      }
      return false
    }
    try {
      if (finishAborted()) return
      if (isInlineCompletionExcludedPath(input.path)) {
        emit(sender, { requestId, type: 'done', text: '' })
        return
      }
      const settings = await Promise.resolve(deps.loadSettings()).catch(() => ({} as SelectionEditSettingsLike))
      if (finishAborted()) return
      const gate = activeSelectionEditProvider(settings || {})
      if (!gate.ok) {
        emit(sender, { requestId, type: 'done', text: '' })
        return
      }
      const provider = gate.provider
      if (provider.id !== 'pit_local' && !String(provider.baseUrl || '').trim()) {
        emit(sender, { requestId, type: 'done', text: '' })
        return
      }
      if (!input.instruction) {
        emit(sender, { requestId, type: 'done', text: '' })
        return
      }
      if (provider.id === 'pit_local' && !deps.chatLocal) {
        emit(sender, { requestId, type: 'done', text: '' })
        return
      }

      let capped = false
      const pushChunk = (token: string) => {
        if (!token || capped) return
        const remaining = SELECTION_EDIT_MAX_OUTPUT_CHARS - rawText.length
        if (remaining <= 0) {
          capped = true
          return
        }
        const part = token.length > remaining ? token.slice(0, remaining) : token
        rawText += part
        emit(sender, { requestId, type: 'chunk', text: part })
        if (part.length < token.length) capped = true
      }

      if (provider.id === 'pit_local') {
        const raw = await deps.chatLocal!(buildSelectionEditPrompt(input), {
          signal: controller.signal,
          maxTokens: SELECTION_EDIT_MAX_OUTPUT_TOKENS,
          onChunk: pushChunk,
        })
        if (finishAborted()) return
        const text = cleanSelectionEditText(raw || rawText)
        emit(sender, { requestId, type: 'done', text: text.slice(0, SELECTION_EDIT_MAX_OUTPUT_CHARS), model: provider.model })
        return
      }

      apiKey = await deps.resolveApiKey(provider.id, provider.apiKey || '').catch(() => '')
      if (finishAborted()) return
      if (!gate.local && !apiKey) {
        emit(sender, { requestId, type: 'done', text: '' })
        return
      }

      const raw = provider.id === 'anthropic'
        ? await requestAnthropic(provider, apiKey, input, controller.signal, pushChunk)
        : await requestOpenAi(provider, apiKey, input, controller.signal, pushChunk)
      if (finishAborted()) return
      const text = cleanSelectionEditText(raw || rawText)
      emit(sender, { requestId, type: 'done', text: text.slice(0, SELECTION_EDIT_MAX_OUTPUT_CHARS), model: provider.model })
    } catch (error: any) {
      if (controller.signal.aborted || error?.name === 'AbortError') {
        if (state.timedOut) emit(sender, { requestId, type: 'error', error: 'Selection edit timed out.' })
        else emit(sender, { requestId, type: 'cancelled' })
        return
      }
      const message = redactKey(String(error?.message || error || 'Selection edit failed.'), apiKey).slice(0, 300)
      emit(sender, { requestId, type: 'error', error: message })
    } finally {
      if (controllers.get(key) === controller) controllers.delete(key)
    }
  }

  const start = (rawRequest: Partial<SelectionEditRequest> | null | undefined, sender: SelectionEditSender): { requestId: string } => {
    const requestId = newId()
    const key = keyFor(requestId, sender?.id)
    const controller = new AbortController()
    controllers.set(key, controller)
    const state = { timedOut: false }
    const timer = setTimeout(() => {
      state.timedOut = true
      controller.abort()
    }, timeoutMs)
    const input = sanitizeSelectionEditRequest(rawRequest)
    // Defer run() so the invoke reply with requestId reaches the renderer before any stream event.
    void (async () => {
      await Promise.resolve()
      await new Promise<void>((resolve) => setImmediate(resolve))
      await run(requestId, key, input, sender, controller, state)
    })().finally(() => {
      clearTimeout(timer)
      if (controllers.get(key) === controller) controllers.delete(key)
    })
    return { requestId }
  }

  return { start, cancel, activeCount: () => controllers.size }
}
