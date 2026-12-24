/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * AI Chat Streaming IPC Handler
 * OpenAI-compatible + Anthropic, with per-key model discovery and per-model fallback.
 */
import { ipcMain, BrowserWindow } from 'electron'
import { loadRuntimeSettings, resolveProviderApiKey } from './settings'
import { createHash } from 'crypto'
import {
  buildModelAttemptList,
  classifyModelError,
  modelFailureCooldownMs,
  rankModels,
  tryModels,
  type ModelErrorKind,
} from '../../src/lib/modelSelect'
import type { TeamTokenBudget } from '../../src/types'
import { toAnthropicContent } from '../../src/lib/vision'
import { chatLocalModel } from '../localModels'
import { DEFAULT_AI_REQUEST_TIMEOUT_MS, providerHttpError } from '../aiRequest'
import { createInlineCompletionService } from '../inlineCompletion'
import { createSelectionEditService } from '../selectionEdit'

type ChatConfig = {
  provider: string
  apiKey: string
  baseUrl: string
  model: string
  messages: any[]
  stream: boolean
  autoSelect?: boolean
  knownModels?: string[]
  modelPerformance?: Record<string, { successes?: number; failures?: number; avgLatencyMs?: number; taskSuccesses?: Record<string, number> }>
  taskKind?: string
  modelBudget?: TeamTokenBudget
  preferFreeModels?: boolean
}

type ChatError = { error: string; kind: ModelErrorKind | 'cancelled'; status?: number; models?: string[] }
type ChatSuccess = { content: string; models?: string[] }

const MODELS_TIMEOUT_MS = 8000
const CACHE_MS = 10 * 60 * 1000
const modelCache = new Map<string, { ids: string[]; at: number }>()
const modelCooldowns = new Map<string, { until: number; reason: string }>()
const activeControllers = new Set<AbortController>()

function trimBase(baseUrl: string) {
  return baseUrl.replace(/\/+$/, '')
}

/** Cache key never contains the raw key. */
function cacheKey(baseUrl: string, apiKey: string) {
  const digest = createHash('sha256').update(apiKey).digest('hex').slice(0, 16)
  return `${trimBase(baseUrl)}::${digest}`
}

function availableModels(baseUrl: string, apiKey: string, ids: string[]): string[] {
  const scope = cacheKey(baseUrl, apiKey)
  const now = Date.now()
  for (const [key, failure] of modelCooldowns) {
    if (failure.until <= now) modelCooldowns.delete(key)
  }
  return ids.filter((id) => (modelCooldowns.get(`${scope}::${id}`)?.until || 0) <= now)
}

function coolDownModel(baseUrl: string, apiKey: string, model: string, error: string, status?: number) {
  const duration = modelFailureCooldownMs(error, status)
  if (duration > 0) modelCooldowns.set(`${cacheKey(baseUrl, apiKey)}::${model}`, { until: Date.now() + duration, reason: error })
}

function cooledModelError(baseUrl: string, apiKey: string, ids: string[]): string | null {
  const scope = cacheKey(baseUrl, apiKey)
  const failures = ids.map((id) => modelCooldowns.get(`${scope}::${id}`))
    .filter((item): item is { until: number; reason: string } => !!item && item.until > Date.now())
  if (failures.length === 0) return null
  const retrySeconds = Math.max(1, Math.ceil((Math.min(...failures.map((item) => item.until)) - Date.now()) / 1000))
  return `All available models are cooling down. Last error: ${failures[0].reason}. Retry in about ${retrySeconds}s.`
}

function redactKey(text: string, apiKey: string) {
  return apiKey && apiKey.length >= 8 ? text.split(apiKey).join('[redacted]') : text
}

function isAbort(err: any, controller?: AbortController) {
  return err?.name === 'AbortError' || !!controller?.signal.aborted
}

async function toError(response: Response, apiKey: string): Promise<ChatError> {
  return providerHttpError(response.status, await response.text().catch(() => ''), (body) => redactKey(body, apiKey))
}

async function listProviderModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const key = cacheKey(baseUrl, apiKey)
  const hit = modelCache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.ids

  const response = await fetch(`${trimBase(baseUrl)}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
  })
  if (!response.ok) return []
  const data: any = await response.json()
  const raw = Array.isArray(data) ? data : data.data || data.models || []
  const ids: string[] = raw
    .map((m: any) => (typeof m === 'string' ? m : m?.id || m?.name))
    .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
  modelCache.set(key, { ids, at: Date.now() })
  return ids
}

async function readSse(
  body: ReadableStream<Uint8Array>,
  getWindows: () => BrowserWindow[],
  extract: (parsed: any) => string | undefined
): Promise<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  let chunks = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    chunks += 1
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() || ''
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue
      const data = line.slice(6).trim()
      if (data === '[DONE]') continue
      try {
        const token = extract(JSON.parse(data))
        if (token) {
          full += token
          for (const window of getWindows()) if (!window.isDestroyed()) window.webContents.send('ai:stream', token)
        }
      } catch {
        // A provider may split JSON across reads; retain the buffer and record only
        // the parser state so diagnostics never expose prompts, keys, or response text.
        console.debug('[ai] ignored incomplete SSE event', { chunks, bufferedBytes: buffer.length })
      }
    }
  }
  console.info('[ai] stream ended', { chunks, contentLength: full.length })
  return full
}

async function completeAnthropic(
  getWindows: () => BrowserWindow[],
  config: ChatConfig,
  signal: AbortSignal
): Promise<ChatSuccess | ChatError> {
  const system = config.messages.filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n\n')
  console.info('[ai] request sent', { provider: config.provider, model: config.model, stream: !!config.stream })
  const response = await fetch(`${trimBase(config.baseUrl)}/v1/messages`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: 8192,
      stream: !!config.stream,
      ...(system ? { system } : {}),
      messages: config.messages
        .filter((m: any) => m.role !== 'system')
        .map((m: any) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: toAnthropicContent(m.content) })),
    }),
  })
  console.info('[ai] response received', { provider: config.provider, model: config.model, status: response.status })

  if (!response.ok) return toError(response, config.apiKey)

  if (config.stream && response.body) {
    const content = await readSse(response.body, getWindows, (p) =>
      p.type === 'content_block_delta' ? p.delta?.text : undefined
    )
    return { content }
  }

  const data = await response.json()
  if (data.error) {
    const error = redactKey(String(data.error.message || JSON.stringify(data.error)), config.apiKey)
    return { error, kind: classifyModelError(error) }
  }
  return { content: data.content?.[0]?.text || '' }
}

async function completeOpenAI(
  getWindows: () => BrowserWindow[],
  config: ChatConfig,
  model: string,
  signal: AbortSignal
): Promise<ChatSuccess | ChatError> {
  try {
    console.info('[ai] request sent', { provider: config.provider, model, stream: !!config.stream })
    const response = await fetch(`${trimBase(config.baseUrl)}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: config.messages,
        max_tokens: 8192,
        stream: !!config.stream,
      }),
    })
    console.info('[ai] response received', { provider: config.provider, model, status: response.status })

    if (!response.ok) return toError(response, config.apiKey)

    if (config.stream && response.body) {
      const content = await readSse(response.body, getWindows, (p) => p.choices?.[0]?.delta?.content)
      return { content }
    }

    const data = await response.json()
    if (data.error) {
      const error = redactKey(String(data.error.message || JSON.stringify(data.error)), config.apiKey)
      return { error, kind: classifyModelError(error) }
    }
    return { content: data.choices?.[0]?.message?.content || '' }
  } catch (err: any) {
    if (isAbort(err)) return { error: 'Cancelled', kind: 'cancelled' }
    const error = redactKey(String(err?.message || err), config.apiKey)
    return { error, kind: classifyModelError(error) }
  }
}

export function registerAiHandlers(getWindows: () => BrowserWindow[]) {
  ipcMain.handle('ai:chat', async (_event, config: ChatConfig) => {
    config = { ...config, apiKey: await resolveProviderApiKey(config.provider, config.apiKey) }
    const controller = new AbortController()
    const timeoutMs = Number(process.env.VD_AGENT_CHAT_TIMEOUT_MS) > 0 ? Number(process.env.VD_AGENT_CHAT_TIMEOUT_MS) : DEFAULT_AI_REQUEST_TIMEOUT_MS
    let timedOut = false
    const timeout = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
    activeControllers.add(controller)

    try {
      if (config.provider === 'pit_local') {
        const prompt = config.messages.filter((message: any) => message.role === 'user').map((message: any) => String(message.content)).join('\n\n')
        const content = await chatLocalModel(prompt, (token) => { for (const window of getWindows()) if (!window.isDestroyed()) window.webContents.send('ai:stream', token) })
        return { content, model: config.model || 'built-in-local' }
      }
      if (config.provider === 'anthropic') {
        const result = await completeAnthropic(getWindows, config, controller.signal)
        if (timedOut) return { error: `Model response timed out after ${Math.ceil(timeoutMs / 1000)}s. Retry or switch models.`, kind: 'other' }
        return 'error' in result ? result : { ...result, model: config.model }
      }

      let discovered: string[] = []
      let models = [config.model]
      if (config.autoSelect !== false) {
        try {
          discovered = await listProviderModels(config.baseUrl, config.apiKey)
          if (discovered.length === 0 && Array.isArray(config.knownModels)) discovered = config.knownModels
          models = buildModelAttemptList(config.model, availableModels(config.baseUrl, config.apiKey, discovered), undefined, config.modelPerformance, config.taskKind, {
            budget: config.modelBudget,
            preferFree: config.preferFreeModels,
          })
        } catch {
          discovered = Array.isArray(config.knownModels) ? config.knownModels : []
          models = buildModelAttemptList(config.model, availableModels(config.baseUrl, config.apiKey, discovered), undefined, config.modelPerformance, config.taskKind, {
            budget: config.modelBudget,
            preferFree: config.preferFreeModels,
          })
        }
        models = availableModels(config.baseUrl, config.apiKey, models)
      }

      if (models.length === 0) {
        const error = cooledModelError(config.baseUrl, config.apiKey, [...discovered, config.model])
        return { error: error || 'No model available for this provider', kind: 'retry-model' }
      }

      const result = await tryModels(
        models,
        (model) => completeOpenAI(getWindows, config, model, controller.signal),
        () => controller.signal.aborted,
        (model, failure) => coolDownModel(config.baseUrl, config.apiKey, model, failure.error, failure.status)
      )
      if (timedOut) return { error: `Model response timed out after ${Math.ceil(timeoutMs / 1000)}s. Retry or switch models.`, kind: 'other' }
      const catalog = rankModels(availableModels(config.baseUrl, config.apiKey, discovered), { budget: config.modelBudget, preferFree: config.preferFreeModels }).slice(0, 40)
      return catalog.length > 0 ? { ...result, models: catalog } : result
    } catch (err: any) {
      if (timedOut) return { error: `Model response timed out after ${Math.ceil(timeoutMs / 1000)}s. Retry or switch models.`, kind: 'other' }
      if (isAbort(err, controller)) return { error: 'Cancelled', kind: 'cancelled' }
      const error = redactKey(String(err?.message || err), config.apiKey)
      return { error, kind: classifyModelError(error) }
    } finally {
      clearTimeout(timeout)
      activeControllers.delete(controller)
    }
  })

  ipcMain.handle('ai:cancel', async () => {
    for (const controller of activeControllers) controller.abort()
    activeControllers.clear()
    return { success: true }
  })

  ipcMain.handle('ai:listModels', async (_event, config: { provider: string; apiKey: string; baseUrl: string; modelBudget?: TeamTokenBudget; preferFreeModels?: boolean }) => {
    const apiKey = await resolveProviderApiKey(config.provider, config.apiKey)
    if (config.provider === 'anthropic' || !apiKey || !config.baseUrl) return []
    try {
      return rankModels(availableModels(config.baseUrl, apiKey, await listProviderModels(config.baseUrl, apiKey)), { budget: config.modelBudget, preferFree: config.preferFreeModels })
    } catch {
      return []
    }
  })

  // Inline ghost-text completions (#86): one request per cursor pause, cancellable per request.
  const inlineCompletions = createInlineCompletionService({
    loadSettings: () => loadRuntimeSettings(),
    resolveApiKey: (providerId, apiKey) => resolveProviderApiKey(providerId, apiKey),
    chatLocal: (prompt, options) => chatLocalModel(prompt, undefined, options),
  })
  ipcMain.handle('ai:inlineComplete', async (event, request) => inlineCompletions.complete(request, event?.sender?.id))
  ipcMain.handle('ai:inlineCancel', async (event, requestId) => ({ success: inlineCompletions.cancel(typeof requestId === 'string' ? requestId : '', event?.sender?.id) }))

  // Ctrl+K selection edits with diff preview (#87): streams to the sender window only.
  const selectionEdits = createSelectionEditService({
    loadSettings: () => loadRuntimeSettings(),
    resolveApiKey: (providerId, apiKey) => resolveProviderApiKey(providerId, apiKey),
    chatLocal: (prompt, options) => chatLocalModel(prompt, options?.onChunk, { signal: options?.signal, maxTokens: options?.maxTokens }),
  })
  ipcMain.handle('ai:selectionEdit', async (event, request) => selectionEdits.start(request, event.sender))
  ipcMain.handle('ai:selectionEditCancel', async (event, requestId) => ({ success: selectionEdits.cancel(typeof requestId === 'string' ? requestId : '', event?.sender?.id) }))
}
