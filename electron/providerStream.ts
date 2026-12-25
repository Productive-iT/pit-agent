/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Shared streaming completion client for OpenAI-compatible and Anthropic
 * providers. Used by ai:chat (electron/handlers/ai.ts) and side-by-side model
 * compare (electron/modelCompare.ts) so there is one streaming path.
 */
import { toAnthropicContent } from '../src/lib/vision'
import { classifyModelError, type ModelErrorKind } from '../src/lib/modelSelect'
import { providerHttpError } from './aiRequest'

export type ProviderStreamMessage = { role: string; content: any }

export type ProviderStreamOptions = {
  providerId: string
  baseUrl: string
  apiKey: string
  model: string
  messages: ProviderStreamMessage[]
  maxTokens?: number
  stream: boolean
  signal: AbortSignal
  onToken?: (token: string) => void
  fetchImpl?: typeof fetch
  label?: string
}

export type ProviderStreamResult =
  | { content: string }
  | { error: string; kind: ModelErrorKind | 'cancelled'; status?: number }

export function trimBase(baseUrl: string) {
  return String(baseUrl || '').replace(/\/+$/, '')
}

export function redactKey(text: string, apiKey: string) {
  return apiKey && apiKey.length >= 8 ? text.split(apiKey).join('[redacted]') : text
}

export async function readSseText(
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
  buffer += decoder.decode()
  if (buffer.trim()) handleLine(buffer)
  return full
}

function extractToken(providerId: string, parsed: any): string | undefined {
  return providerId === 'anthropic'
    ? parsed?.type === 'content_block_delta' ? parsed?.delta?.text : undefined
    : parsed?.choices?.[0]?.delta?.content
}

export async function streamProviderCompletion(options: ProviderStreamOptions): Promise<ProviderStreamResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  const label = options.label ?? '[ai]'
  const apiKey = options.apiKey || ''
  const { model } = options
  const anthropic = options.providerId === 'anthropic'
  const maxTokens = options.maxTokens ?? 8192
  try {
    console.info(`${label} request sent`, { provider: options.providerId, model, stream: !!options.stream })
    const response = anthropic
      ? await fetchImpl(`${trimBase(options.baseUrl)}/v1/messages`, {
          method: 'POST',
          signal: options.signal,
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: maxTokens,
            stream: !!options.stream,
            ...(options.messages.some((m) => m.role === 'system') ? {
              system: options.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n'),
            } : {}),
            messages: options.messages
              .filter((m) => m.role !== 'system')
              .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: toAnthropicContent(m.content) })),
          }),
        })
      : await fetchImpl(`${trimBase(options.baseUrl)}/chat/completions`, {
          method: 'POST',
          signal: options.signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: options.messages,
            max_tokens: maxTokens,
            stream: !!options.stream,
          }),
        })
    console.info(`${label} response received`, { provider: options.providerId, model, status: response.status })

    if (!response.ok) {
      return providerHttpError(response.status, await response.text().catch(() => ''), (body) => redactKey(body, apiKey))
    }

    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase()
    if (options.stream && response.body && !contentType.includes('application/json')) {
      const content = await readSseText(
        response.body,
        (parsed) => extractToken(options.providerId, parsed),
        (token) => { options.onToken?.(token) },
      )
      return { content }
    }

    const data: any = await response.json()
    if (data?.error) {
      const error = redactKey(String(data.error.message || JSON.stringify(data.error)), apiKey)
      return { error, kind: classifyModelError(error) }
    }
    const content = anthropic
      ? String(data?.content?.[0]?.text || '')
      : String(data?.choices?.[0]?.message?.content || '')
    return { content }
  } catch (err: any) {
    if (err?.name === 'AbortError' || options.signal.aborted) return { error: 'Cancelled', kind: 'cancelled' }
    const error = redactKey(String(err?.message || err), apiKey)
    return { error, kind: classifyModelError(error) }
  }
}
