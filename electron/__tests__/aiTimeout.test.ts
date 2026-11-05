import { describe, expect, it, vi } from 'vitest'

import { providerHttpError, withAiRequestTimeout } from '../aiRequest'

describe('AI request safety', () => {
  it('turns a provider stream that never ends into a visible timeout error', async () => {
    vi.useFakeTimers()
    const pending = withAiRequestTimeout(() => new Promise<string>(() => {}), 120)
    const assertion = expect(pending).rejects.toThrow('Model response timed out after 1s. Retry')
    await vi.advanceTimersByTimeAsync(120)
    await assertion
    vi.useRealTimers()
  })

  it('preserves a clear rate-limit status for 429 responses', () => {
    const result = providerHttpError(429, 'quota exceeded')
    expect(result.error).toContain('API error (429)')
    expect(result.error).toMatch(/quota exceeded/i)
    expect(result.kind).toBe('retry-model')
  })
})
