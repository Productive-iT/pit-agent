/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
import { describe, it, expect } from 'vitest'
import {
  COMPARE_MAX_CONTEXT_CHARS, COMPARE_MAX_HISTORY_MESSAGES, COMPARE_MAX_PROMPT_CHARS,
  MAX_COMPARE_MODELS, buildCompareMessages, compareModelIsRemote, compareReplyCost,
  estimateCompareCost, formatCompareCost, listCompareCandidates, normalizeModelCompareSettings,
  remoteCompareModels, sanitizeCompareRequest,
} from './modelCompare'

const providers = [
  { id: 'ollama', name: 'Ollama (Local)', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'ollama', model: 'qwen2.5-coder:7b', models: ['qwen2.5-coder:7b', 'llama3.2:3b'] },
  { id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: '', hasKey: true, model: 'llama-3.3-70b-versatile', models: ['llama-3.3-70b-versatile'] },
  { id: 'unconfigured', name: 'Unconfigured', baseUrl: 'https://example.test/v1', apiKey: '', model: 'none' },
  { id: 'pit_local', name: 'PIT Local', baseUrl: 'builtin://local', apiKey: 'pit-local', model: 'built-in-local' },
  { id: 'custom', name: 'Custom', baseUrl: 'https://custom.example.test/v1', apiKey: 'secret-key-value', model: 'custom-model' },
]

describe('model compare rules (#91)', () => {
  it('is off by default in normalized settings', () => {
    expect(normalizeModelCompareSettings().modelCompareEnabled).toBe(false)
    expect(normalizeModelCompareSettings({ modelCompareEnabled: 'yes' }).modelCompareEnabled).toBe(false)
    expect(normalizeModelCompareSettings({ modelCompareEnabled: true }).modelCompareEnabled).toBe(true)
  })

  it('lists candidates only from configured providers, including catalog models, and dedupes', () => {
    const candidates = listCompareCandidates({ providers })
    expect(candidates.map((candidate) => `${candidate.providerId}:${candidate.model}`)).toEqual([
      'ollama:qwen2.5-coder:7b',
      'ollama:llama3.2:3b',
      'groq:llama-3.3-70b-versatile',
      'pit_local:built-in-local',
      'custom:custom-model',
    ])
    expect(candidates.find((candidate) => candidate.providerId === 'ollama')?.local).toBe(true)
    expect(candidates.find((candidate) => candidate.providerId === 'groq')?.local).toBe(false)
    expect(candidates.find((candidate) => candidate.providerId === 'custom')?.label).toBe('Custom · custom-model')
  })

  it('classifies loopback and pit_local models as local, remote and unknown providers as remote', () => {
    expect(compareModelIsRemote({ providerId: 'ollama', model: 'qwen2.5-coder:7b' }, providers)).toBe(false)
    expect(compareModelIsRemote({ providerId: 'pit_local', model: 'built-in-local' }, providers)).toBe(false)
    expect(compareModelIsRemote({ providerId: 'groq', model: 'llama-3.3-70b-versatile' }, providers)).toBe(true)
    expect(compareModelIsRemote({ providerId: 'missing', model: 'x' }, providers)).toBe(true)
    expect(remoteCompareModels([
      { providerId: 'ollama', model: 'a' }, { providerId: 'groq', model: 'b' }, { providerId: 'custom', model: 'c' },
    ], providers).map((ref) => ref.providerId)).toEqual(['groq', 'custom'])
  })

  it('sanitizes compare requests: needs 2-3 models, caps at 3, dedupes, and bounds inputs', () => {
    expect(sanitizeCompareRequest({ prompt: '   ', models: [{ providerId: 'ollama', model: 'a' }, { providerId: 'groq', model: 'b' }] })).toEqual({ ok: false, error: 'Type a prompt before comparing models.' })
    expect(sanitizeCompareRequest({ prompt: 'hi', models: [{ providerId: 'ollama', model: 'a' }] })).toEqual({ ok: false, error: 'Pick 2 or 3 models to compare.' })
    const capped = sanitizeCompareRequest({
      prompt: `  ${'p'.repeat(COMPARE_MAX_PROMPT_CHARS + 50)}  `,
      models: [
        { providerId: 'ollama', model: 'a' },
        { providerId: 'ollama', model: 'a' },
        { providerId: 'lmstudio', model: 'b' },
        { providerId: 'llamacpp', model: 'c' },
        { providerId: 'groq', model: 'd' },
      ],
      context: 'c'.repeat(COMPARE_MAX_CONTEXT_CHARS + 100),
      history: Array.from({ length: COMPARE_MAX_HISTORY_MESSAGES + 5 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `h${index}` })),
      conversationId: 'session-1',
      confirmedRemote: 'yes' as any,
    })
    expect(capped.ok).toBe(true)
    if (!capped.ok) return
    expect(capped.request.prompt).toHaveLength(COMPARE_MAX_PROMPT_CHARS)
    expect(capped.request.models).toEqual([
      { providerId: 'ollama', model: 'a' },
      { providerId: 'lmstudio', model: 'b' },
      { providerId: 'llamacpp', model: 'c' },
    ])
    expect(capped.request.models.length).toBeLessThanOrEqual(MAX_COMPARE_MODELS)
    expect(capped.request.context).toHaveLength(COMPARE_MAX_CONTEXT_CHARS)
    expect(capped.request.history).toHaveLength(COMPARE_MAX_HISTORY_MESSAGES)
    expect(capped.request.history[0].content).toBe('h5')
    expect(capped.request.confirmedRemote).toBe(false)
    expect(capped.request.conversationId).toBe('session-1')
    const unsafe = sanitizeCompareRequest({ prompt: 'hi', models: [{ providerId: 'bad id!', model: 'a' }, { providerId: 'ollama', model: 'b' }, { providerId: 'groq', model: 'c' }], conversationId: '../escape' })
    expect(unsafe.ok).toBe(true)
    if (unsafe.ok) {
      expect(unsafe.request.models.map((ref) => ref.providerId)).toEqual(['ollama', 'groq'])
      expect(unsafe.request.conversationId).toBeUndefined()
    }
  })

  it('builds the same messages for every compared model with system prompt, history, and mention context', () => {
    const messages = buildCompareMessages({
      prompt: 'Which approach is safer?',
      context: '@file src/app.ts\n[file] src/app.ts',
      history: [{ role: 'user', content: 'Earlier question' }, { role: 'assistant', content: 'Earlier answer' }],
    })
    expect(messages[0].role).toBe('system')
    expect(messages.slice(1, 3)).toEqual([{ role: 'user', content: 'Earlier question' }, { role: 'assistant', content: 'Earlier answer' }])
    expect(messages[3].role).toBe('user')
    expect(messages[3].content).toContain('Which approach is safer?')
    expect(messages[3].content).toContain('@file src/app.ts')
  })

  it('estimates cost when pricing exists and reports unknown otherwise', () => {
    const table = { openai: { inputPerMillion: 2.5, outputPerMillion: 10 } }
    const known = estimateCompareCost(table, 'openai', 'gpt-4o', 1_000_000, 1_000_000)
    expect(known).toBeCloseTo(12.5)
    expect(formatCompareCost(known)).toBe('$12.5000')
    expect(estimateCompareCost(table, 'unpriced-custom', 'mystery-model', 1000, 1000)).toBeNull()
    expect(formatCompareCost(null)).toBe('unknown')
    expect(compareReplyCost(table, { providerId: 'openai', model: 'gpt-4o', inputTokens: 2000, outputTokens: 1000 })).toBeCloseTo(0.015)
    expect(compareReplyCost(table, { providerId: 'unpriced-custom', model: 'mystery-model', inputTokens: 2000, outputTokens: 1000 })).toBeNull()
  })
})
