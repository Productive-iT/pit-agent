import { describe, expect, it } from 'vitest'
import { blockReason, clearEmergencyStop, computerActionDetail, createRateLimiter, emergencyStop, executeComputerAction, maskComputerText, sendKeysValue } from '../computerUse'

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
  it('records absolute coordinates in safe fixture mode', async () => {
    const previous = process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = '1'
    clearEmergencyStop()
    const result = await executeComputerAction('computer_click', { x: 321, y: 654 })
    expect(result.testAction).toEqual({ name: 'computer_click', args: { x: 321, y: 654 } })
    if (previous === undefined) delete process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    else process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = previous
  })
  it('clears the emergency stop when computer use is re-enabled', async () => {
    const previous = process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = '1'
    emergencyStop()
    expect((await executeComputerAction('computer_key', { key: 'ENTER' })).success).toBe(false)
    clearEmergencyStop()
    expect((await executeComputerAction('computer_key', { key: 'ENTER' })).success).toBe(true)
    if (previous === undefined) delete process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    else process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = previous
  })
  it('returns a non-empty screenshot fixture image', async () => {
    const previous = process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = '1'
    clearEmergencyStop()
    const result = await executeComputerAction('computer_screenshot', {})
    expect(result.imageData?.startsWith('data:image/png;base64,')).toBe(true)
    expect(result.imageData?.length).toBeGreaterThan(40)
    if (previous === undefined) delete process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    else process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = previous
  })
  it('escapes SendKeys specials only for typed text', () => {
    expect(sendKeysValue('computer_type', 'a+b{c}')).toBe('a{+}b{{}c{}}')
    expect(sendKeysValue('computer_key', "{ENTER}")).toBe('{ENTER}')
    expect(sendKeysValue('computer_key', '^c')).toBe('^c')
  })
})
