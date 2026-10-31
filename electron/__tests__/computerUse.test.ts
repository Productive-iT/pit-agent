import { describe, expect, it } from 'vitest'
import { blockReason, computerActionDetail, createRateLimiter, maskComputerText } from '../computerUse'

describe('computer use safety policy', () => {
  it('blocks protected surfaces by title or URL', () => {
    expect(blockReason('Bitwarden', '')).toContain('protected surface')
    expect(blockReason('', 'https://example.test/checkout')).toContain('protected surface')
    expect(blockReason('Docs', 'https://example.test/docs')).toBeUndefined()
  })
  it('masks password-like fields and truncates long text', () => {
    expect(maskComputerText('secret-value', 'password')).toBe('[redacted]')
    expect(maskComputerText('123456789012345678901234567890123456789012345', 'notes')).toHaveLength(41)
  })
  it('describes exact action targets without exposing secrets', () => {
    expect(computerActionDetail('computer_click', { x: 10, y: 20 })).toContain('(10, 20)')
    expect(computerActionDetail('computer_type', { text: 'abc', fieldName: 'password' })).toContain('[redacted]')
  })
  it('enforces 30 actions per minute', () => {
    const limiter = createRateLimiter(30, 60_000)
    for (let i = 0; i < 30; i++) expect(limiter.allow(1000)).toBe(true)
    expect(limiter.allow(1000)).toBe(false)
    expect(limiter.allow(61_001)).toBe(true)
  })
})
