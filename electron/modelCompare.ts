/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Main-process side-by-side model compare service (#91).
 * Fans out one prompt to 2-3 models in parallel through the shared streaming
 * client, with a request id and AbortController per stream, a per-stream
 * timeout, sender-scoped events, and a remote-model confirm gate.
 */
import { randomUUID } from 'node:crypto'
import {
  COMPARE_MAX_OUTPUT_TOKENS,
  COMPARE_STREAM_TIMEOUT_MS,
  buildCompareMessages,
  compareModelIsRemote,
  compareProviderIsLocal,
  estimateCompareTokens,
  sanitizeCompareRequest,
  type CompareModelRef,
  type CompareProviderLike,
  type CompareSettingsLike,
  type CompareStartRequest,
  type CompareStartResult,
  type CompareStreamEvent,
  type SanitizedCompareRequest,
} from '../src/lib/modelCompare'
import { streamProviderCompletion } from './providerStream'

export const COMPARE_STREAM_CHANNEL = 'ai:compareStream'

export type CompareSender = {
  id?: string | number
  send: (channel: string, event: CompareStreamEvent) => void
}

export type ModelCompareDeps = {
  loadSettings: () => Promise<CompareSettingsLike>
  resolveApiKey: (providerId: string, apiKey: string) => Promise<string>
  fetchImpl?: typeof fetch
  chatLocal?: (prompt: string, options?: { signal?: AbortSignal; maxTokens?: number; onChunk?: (text: string) => void }) => Promise<string>
  timeoutMs?: number
  randomId?: () => string
}

type CompareEntry = { controllers: Map<number, AbortController>; paneCount: number }

export function createModelCompareService(deps: ModelCompareDeps) {
  const fetchImpl = deps.fetchImpl ?? fetch
  const timeoutMs = deps.timeoutMs ?? COMPARE_STREAM_TIMEOUT_MS
  const newId = deps.randomId ?? (() => randomUUID())
  const active = new Map<string, CompareEntry>()

  const keyFor = (compareId: string, senderId?: CompareSender['id']) => `${senderId ?? 'local'}::${compareId}`

  const emit = (sender: CompareSender, event: CompareStreamEvent) => {
    try {
      if (typeof sender?.send === 'function') sender.send(COMPARE_STREAM_CHANNEL, event)
    } catch {
      // The sender window closed; nothing to send.
    }
  }

  const cancel = (compareId: string, senderId?: CompareSender['id']): boolean => {
    if (typeof compareId !== 'string' || !compareId.trim()) return false
    const key = keyFor(compareId.trim(), senderId)
    const entry = active.get(key)
    if (!entry) return false
    active.delete(key)
    for (const controller of entry.controllers.values()) controller.abort()
    return true
  }

  /** Abort one pane only. The pane index must be an integer inside the compare's pane count. */
  const cancelPane = (compareId: string, paneIndex: number, senderId?: CompareSender['id']): boolean => {
    if (typeof compareId !== 'string' || !compareId.trim()) return false
    if (typeof paneIndex !== 'number' || !Number.isInteger(paneIndex)) return false
    const entry = active.get(keyFor(compareId.trim(), senderId))
    if (!entry) return false
    if (paneIndex < 0 || paneIndex >= entry.paneCount) return false
    const controller = entry.controllers.get(paneIndex)
    if (!controller) return false
    controller.abort()
    return true
  }

  const runStream = async (
    compareId: string,
    key: string,
    streamIndex: number,
    ref: CompareModelRef,
    provider: CompareProviderLike,
    request: SanitizedCompareRequest,
    inputTokens: number,
    sender: CompareSender,
    entry: CompareEntry,
    controller: AbortController,
    state: { timedOut: boolean },
  ): Promise<void> => {
    const base = { compareId, streamIndex, providerId: ref.providerId, model: ref.model }
    const startedAt = Date.now()
    let firstTokenMs: number | null = null
    let text = ''
    let apiKey: string
    const finishAborted = () => {
      if (!controller.signal.aborted) return false
      if (state.timedOut) emit(sender, { ...base, type: 'error', error: `Model timed out after ${Math.ceil(timeoutMs / 1000)}s.`, totalMs: Date.now() - startedAt })
      else emit(sender, { ...base, type: 'cancelled', text, totalMs: Date.now() - startedAt })
      return true
    }
    const onToken = (token: string) => {
      if (!token || controller.signal.aborted) return
      if (firstTokenMs === null) firstTokenMs = Math.max(0, Date.now() - startedAt)
      text += token
      emit(sender, { ...base, type: 'chunk', text: token })
    }
    try {
      if (finishAborted()) return
      const messages = buildCompareMessages(request)
      if (provider.id === 'pit_local') {
        if (!deps.chatLocal) {
          emit(sender, { ...base, type: 'error', error: 'Built-in local models are unavailable in this build.', totalMs: Date.now() - startedAt })
          return
        }
        const prompt = messages.map((message) => `${message.role}: ${message.content}`).join('\n\n')
        const raw = await deps.chatLocal(prompt, { signal: controller.signal, maxTokens: COMPARE_MAX_OUTPUT_TOKENS, onChunk: onToken })
        if (finishAborted()) return
        const finalText = text || String(raw || '')
        emit(sender, {
          ...base, type: 'done', text: finalText, firstTokenMs,
          totalMs: Date.now() - startedAt, inputTokens, outputTokens: estimateCompareTokens(finalText),
        })
        return
      }

      apiKey = await deps.resolveApiKey(provider.id, provider.apiKey || '').catch(() => '')
      if (finishAborted()) return
      if (!compareProviderIsLocal(provider) && !apiKey) {
        emit(sender, { ...base, type: 'error', error: `Add an API key for ${provider.name || provider.id} before comparing with this model.`, totalMs: Date.now() - startedAt })
        return
      }

      const result = await streamProviderCompletion({
        providerId: provider.id,
        baseUrl: provider.baseUrl || '',
        apiKey,
        model: ref.model,
        messages,
        maxTokens: COMPARE_MAX_OUTPUT_TOKENS,
        stream: true,
        signal: controller.signal,
        onToken,
        fetchImpl,
        label: '[compare]',
      })
      if (finishAborted()) return
      if ('error' in result) {
        if (result.kind === 'cancelled' || result.error === 'Cancelled') {
          emit(sender, { ...base, type: 'cancelled', text, totalMs: Date.now() - startedAt })
          return
        }
        emit(sender, { ...base, type: 'error', error: [...String(result.error || 'Compare request failed.')].slice(0, 300).join(''), totalMs: Date.now() - startedAt })
        return
      }
      const finalText = result.content || text
      emit(sender, {
        ...base, type: 'done', text: finalText, firstTokenMs,
        totalMs: Date.now() - startedAt, inputTokens, outputTokens: estimateCompareTokens(finalText),
      })
    } catch (error: any) {
      if (controller.signal.aborted || error?.name === 'AbortError') {
        if (!state.timedOut) {
          emit(sender, { ...base, type: 'cancelled', text, totalMs: Date.now() - startedAt })
          return
        }
        emit(sender, { ...base, type: 'error', error: `Model timed out after ${Math.ceil(timeoutMs / 1000)}s.`, totalMs: Date.now() - startedAt })
        return
      }
      const message = [...String(error?.message || error || 'Compare request failed.')].slice(0, 300).join('')
      emit(sender, { ...base, type: 'error', error: message, totalMs: Date.now() - startedAt })
    } finally {
      entry.controllers.delete(streamIndex)
      if (entry.controllers.size === 0 && active.get(key) === entry) active.delete(key)
    }
  }

  const start = async (rawRequest: Partial<CompareStartRequest> | null | undefined, sender: CompareSender): Promise<CompareStartResult> => {
    const sanitized = sanitizeCompareRequest(rawRequest)
    if (!sanitized.ok) return { error: sanitized.error, code: 'INVALID_REQUEST' }
    const request = sanitized.request
    const settings = await Promise.resolve(deps.loadSettings()).catch(() => ({} as CompareSettingsLike))
    if (settings?.modelCompareEnabled !== true) {
      return { error: 'Model compare is off. Turn it on in Settings → Models.', code: 'COMPARE_DISABLED' }
    }
    const providers = Array.isArray(settings.providers) ? settings.providers : []
    const resolved: Array<{ ref: CompareModelRef; provider: CompareProviderLike }> = []
    for (const ref of request.models) {
      const provider = providers.find((item) => item.id === ref.providerId)
      if (!provider) return { error: `Provider ${ref.providerId} is not configured.`, code: 'NO_PROVIDER' }
      if (provider.id !== 'pit_local' && !String(provider.baseUrl || '').trim()) {
        return { error: `Provider ${provider.name || provider.id} has no base URL.`, code: 'NO_PROVIDER' }
      }
      resolved.push({ ref, provider })
    }
    if (request.models.some((ref) => compareModelIsRemote(ref, providers)) && request.confirmedRemote !== true) {
      return { error: 'Remote models need confirmation before any request is sent.', code: 'REMOTE_CONFIRM_REQUIRED' }
    }

    const compareId = newId()
    const key = keyFor(compareId, sender?.id)
    const entry: CompareEntry = { controllers: new Map(), paneCount: resolved.length }
    active.set(key, entry)
    const inputTokens = estimateCompareTokens(buildCompareMessages(request).map((message) => message.content).join(''))
    const streams = resolved.map(({ ref, provider }, streamIndex) => ({
      streamIndex,
      providerId: ref.providerId,
      model: ref.model,
      local: compareProviderIsLocal(provider),
    }))

    resolved.forEach(({ ref, provider }, streamIndex) => {
      const controller = new AbortController()
      entry.controllers.set(streamIndex, controller)
      const state = { timedOut: false }
      const timer = setTimeout(() => {
        state.timedOut = true
        controller.abort()
      }, timeoutMs)
      // Defer run() so the invoke reply with compareId reaches the renderer before any stream event.
      void (async () => {
        await Promise.resolve()
        await new Promise<void>((resolve) => setImmediate(resolve))
        await runStream(compareId, key, streamIndex, ref, provider, request, inputTokens, sender, entry, controller, state)
      })().finally(() => clearTimeout(timer))
    })

    return { compareId, streams }
  }

  return { start, cancel, cancelPane, activeCount: () => active.size }
}
