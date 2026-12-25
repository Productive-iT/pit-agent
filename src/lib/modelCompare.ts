/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Pure rules for side-by-side model compare (#91).
 * Shared by the main-process compare service and the renderer.
 * Locality uses the same rule as inline completions (#86).
 */
import { isLocalInlineProvider } from './inlineSuggestions'
import { estimateCost, normalizePricingTable, priceFor, type PricingTable } from './costTable'

export const MIN_COMPARE_MODELS = 2
export const MAX_COMPARE_MODELS = 3
export const COMPARE_STREAM_TIMEOUT_MS = 120_000
export const COMPARE_MAX_PROMPT_CHARS = 12_000
export const COMPARE_MAX_CONTEXT_CHARS = 60_000
export const COMPARE_MAX_HISTORY_MESSAGES = 10
export const COMPARE_MAX_HISTORY_CHARS = 4_000
export const COMPARE_MAX_OUTPUT_TOKENS = 2048
export const COMPARE_MAX_REPLY_CHARS = 64_000
export const COMPARE_ASSUMED_OUTPUT_TOKENS = 800
export const COMPARE_SYSTEM_PROMPT = 'You are PIT Agent. Compare mode: answer the user prompt directly and completely. No tools are available in this mode.'

export type CompareModelRef = { providerId: string; model: string }

export type CompareProviderLike = {
  id: string
  name?: string
  baseUrl?: string
  apiKey?: string
  hasKey?: boolean
  model?: string
  models?: string[]
}

export type CompareSettingsLike = {
  modelCompareEnabled?: boolean
  activeProvider?: string
  providers?: CompareProviderLike[]
}

export type CompareHistoryMessage = { role: 'user' | 'assistant'; content: string }

export type CompareStartRequest = {
  prompt: string
  models: CompareModelRef[]
  conversationId?: string
  /** Same attached mention context for every compared model (#89). */
  context?: string
  history?: CompareHistoryMessage[]
  confirmedRemote?: boolean
}

export type CompareStreamInfo = {
  streamIndex: number
  providerId: string
  model: string
  local: boolean
}

export type CompareStreamEventBase = {
  compareId: string
  streamIndex: number
  providerId: string
  model: string
}

export type CompareStreamEvent =
  | (CompareStreamEventBase & { type: 'chunk'; text: string })
  | (CompareStreamEventBase & { type: 'done'; text: string; firstTokenMs: number | null; totalMs: number; inputTokens: number; outputTokens: number })
  | (CompareStreamEventBase & { type: 'error'; error: string; totalMs: number })
  | (CompareStreamEventBase & { type: 'cancelled'; text: string; totalMs: number })

export type CompareStartErrorCode = 'COMPARE_DISABLED' | 'REMOTE_CONFIRM_REQUIRED' | 'INVALID_REQUEST' | 'NO_PROVIDER'

export type CompareStartResult =
  | { compareId: string; streams: CompareStreamInfo[] }
  | { error: string; code: CompareStartErrorCode }

export type CompareModelCandidate = {
  providerId: string
  providerName: string
  model: string
  local: boolean
  label: string
}

/** Opt-in feature flag; missing or malformed settings keep compare off. */
export function normalizeModelCompareSettings(settings: Record<string, unknown> = {}) {
  return { modelCompareEnabled: settings.modelCompareEnabled === true }
}

export function compareModelKey(ref: Pick<CompareModelRef, 'providerId' | 'model'>): string {
  return `${ref.providerId}::${ref.model}`
}

export function compareProviderIsLocal(provider: CompareProviderLike | undefined | null): boolean {
  if (!provider) return false
  if (String(provider.id || '').toLowerCase() === 'pit_local') return true
  return isLocalInlineProvider(provider.id, provider.baseUrl)
}

/** Unknown providers count as remote so they never run without confirmation. */
export function compareModelIsRemote(ref: CompareModelRef, providers: CompareProviderLike[] = []): boolean {
  const provider = providers.find((item) => item.id === ref.providerId)
  return !compareProviderIsLocal(provider)
}

export function remoteCompareModels(models: CompareModelRef[], providers: CompareProviderLike[] = []): CompareModelRef[] {
  return models.filter((ref) => compareModelIsRemote(ref, providers))
}

export function listCompareCandidates(settings: CompareSettingsLike | null | undefined): CompareModelCandidate[] {
  const seen = new Set<string>()
  const candidates: CompareModelCandidate[] = []
  for (const provider of settings?.providers || []) {
    if (!provider?.id) continue
    if (!provider.hasKey && !String(provider.apiKey || '').trim()) continue
    if (provider.id !== 'pit_local' && !String(provider.baseUrl || '').trim()) continue
    const local = compareProviderIsLocal(provider)
    const providerName = provider.name || provider.id
    const models = Array.from(new Set([provider.model || '', ...(Array.isArray(provider.models) ? provider.models : [])]
      .map((value) => String(value || '').trim())
      .filter(Boolean))).slice(0, 12)
    for (const model of models) {
      const ref = { providerId: provider.id, model }
      const key = compareModelKey(ref)
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({ providerId: provider.id, providerName, model, local, label: `${providerName} · ${model}` })
      if (candidates.length >= 40) return candidates
    }
  }
  return candidates
}

export type SanitizedCompareRequest = {
  prompt: string
  models: CompareModelRef[]
  conversationId?: string
  context: string
  history: CompareHistoryMessage[]
  confirmedRemote: boolean
}

export function sanitizeCompareRequest(raw: Partial<CompareStartRequest> | null | undefined):
  | { ok: true; request: SanitizedCompareRequest }
  | { ok: false; error: string } {
  const prompt = typeof raw?.prompt === 'string' ? raw.prompt.trim().slice(0, COMPARE_MAX_PROMPT_CHARS) : ''
  if (!prompt) return { ok: false, error: 'Type a prompt before comparing models.' }
  const rawModels = Array.isArray(raw?.models) ? raw.models : []
  const seen = new Set<string>()
  const models: CompareModelRef[] = []
  for (const item of rawModels) {
    if (!item || typeof item !== 'object') continue
    const providerId = typeof (item as any).providerId === 'string' ? (item as any).providerId.trim() : ''
    const model = typeof (item as any).model === 'string' ? (item as any).model.trim().slice(0, 200) : ''
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(providerId) || !model) continue
    const key = compareModelKey({ providerId, model })
    if (seen.has(key)) continue
    seen.add(key)
    models.push({ providerId, model })
    if (models.length >= MAX_COMPARE_MODELS) break
  }
  if (models.length < MIN_COMPARE_MODELS) return { ok: false, error: 'Pick 2 or 3 models to compare.' }
  const context = typeof raw?.context === 'string' ? raw.context.slice(0, COMPARE_MAX_CONTEXT_CHARS) : ''
  const history: CompareHistoryMessage[] = []
  for (const item of Array.isArray(raw?.history) ? raw.history.slice(-COMPARE_MAX_HISTORY_MESSAGES) : []) {
    if (!item || typeof item !== 'object') continue
    const role = (item as any).role === 'assistant' ? 'assistant' : (item as any).role === 'user' ? 'user' : null
    const content = typeof (item as any).content === 'string' ? (item as any).content.slice(0, COMPARE_MAX_HISTORY_CHARS) : ''
    if (!role || !content.trim()) continue
    history.push({ role, content })
  }
  const rawConversationId = typeof raw?.conversationId === 'string' ? raw.conversationId.trim() : ''
  const conversationId = /^[A-Za-z0-9_-]{1,100}$/.test(rawConversationId) ? rawConversationId : undefined
  return {
    ok: true,
    request: { prompt, models, conversationId, context, history, confirmedRemote: raw?.confirmedRemote === true },
  }
}

export function compareUserContent(prompt: string, context = ''): string {
  return context ? `${prompt}\n\n${context}` : prompt
}

export function buildCompareMessages(request: Pick<SanitizedCompareRequest, 'prompt' | 'context' | 'history'>): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  return [
    { role: 'system', content: COMPARE_SYSTEM_PROMPT },
    ...(request.history || []).map((message) => ({ role: message.role, content: message.content })),
    { role: 'user', content: compareUserContent(request.prompt, request.context) },
  ]
}

export function estimateCompareTokens(text: string): number {
  return Math.max(0, Math.ceil(String(text || '').length / 4))
}

/** Estimated cost for one compared model, or null when no pricing exists for the provider. */
export function estimateCompareCost(
  table: PricingTable | Record<string, unknown> | undefined,
  providerId: string,
  model: string | undefined,
  inputTokens: number,
  outputTokens: number,
): number | null {
  const normalized = normalizePricingTable(table)
  const price = priceFor(normalized, providerId, model)
  if (price.inputPerMillion <= 0 && price.outputPerMillion <= 0) return null
  return estimateCost(normalized, providerId, model, inputTokens, outputTokens)
}

export function formatCompareCost(cost: number | null | undefined): string {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) return 'unknown'
  return `$${Math.max(0, cost).toFixed(4)}`
}

export function compareModelLabel(settings: CompareSettingsLike | null | undefined, providerId: string, model: string): string {
  const provider = (settings?.providers || []).find((item) => item.id === providerId)
  return `${provider?.name || providerId} · ${model}`
}

export function compareReplyCost(
  table: PricingTable | Record<string, unknown> | undefined,
  reply: { providerId: string; model: string; inputTokens?: number; outputTokens?: number },
): number | null {
  return estimateCompareCost(table, reply.providerId, reply.model, reply.inputTokens || 0, reply.outputTokens || 0)
}
