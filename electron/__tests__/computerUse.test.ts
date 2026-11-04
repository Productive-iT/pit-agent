import { describe, expect, it } from 'vitest'
import { blockReason, buildUnicodeInputEvents, clearEmergencyStop, computerActionDetail, createRateLimiter, emergencyStop, executeComputerAction, maskComputerText, sendKeysKeyValue, unicodeInputScript, unicodeInputSource } from '../computerUse'

describe('computer use safety policy', () => {
  const windowsOnly = it.skipIf(process.platform !== 'win32')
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
  windowsOnly('records absolute coordinates in safe fixture mode', async () => {
    const previous = process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = '1'
    clearEmergencyStop()
    const result = await executeComputerAction('computer_click', { x: 321, y: 654 })
    expect(result.testAction).toEqual({ name: 'computer_click', args: { x: 321, y: 654 } })
    if (previous === undefined) delete process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    else process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = previous
  })
  windowsOnly('clears the emergency stop when computer use is re-enabled', async () => {
    const previous = process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = '1'
    emergencyStop()
    expect((await executeComputerAction('computer_key', { key: 'ENTER' })).success).toBe(false)
    clearEmergencyStop()
    expect((await executeComputerAction('computer_key', { key: 'ENTER' })).success).toBe(true)
    if (previous === undefined) delete process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    else process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = previous
  })
  windowsOnly('returns a non-empty screenshot fixture image', async () => {
    const previous = process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = '1'
    clearEmergencyStop()
    const result = await executeComputerAction('computer_screenshot', {})
    expect(result.imageData?.startsWith('data:image/png;base64,')).toBe(true)
    expect(result.imageData?.length).toBeGreaterThan(40)
    if (previous === undefined) delete process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    else process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = previous
  })
  it('returns a clear unsupported error on non-Windows platforms', async () => {
    const original = process.platform
    const previous = process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
    process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = '1'
    try {
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
      clearEmergencyStop()
      await expect(executeComputerAction('computer_screenshot', {})).resolves.toMatchObject({ success: false, error: expect.stringContaining('Windows only') })
    } finally {
      Object.defineProperty(process, 'platform', { value: original, configurable: true })
      if (previous === undefined) delete process.env.VD_AGENT_COMPUTER_USE_TEST_MODE
      else process.env.VD_AGENT_COMPUTER_USE_TEST_MODE = previous
    }
  })
  it('keeps SendKeys key chords unchanged and escapes only PowerShell quotes', () => {
    expect(sendKeysKeyValue("{ENTER}")).toBe('{ENTER}')
    expect(sendKeysKeyValue('^c')).toBe('^c')
    expect(sendKeysKeyValue("it's")).toBe("it''s")
  })
  it('builds Unicode SendInput events for punctuation and Hindi UTF-16 units', () => {
    const events = buildUnicodeInputEvents('a+b (test) ~%^{}[]')
    expect(events).toHaveLength('a+b (test) ~%^{}[]'.length * 2)
    expect(events.slice(0, 4)).toEqual([
      { scanCode: 'a'.charCodeAt(0), keyUp: false },
      { scanCode: 'a'.charCodeAt(0), keyUp: true },
      { scanCode: '+'.charCodeAt(0), keyUp: false },
      { scanCode: '+'.charCodeAt(0), keyUp: true },
    ])
    const hindi = 'नमस्ते'
    const hindiEvents = buildUnicodeInputEvents(hindi)
    expect(hindiEvents.map((event) => event.scanCode)).toEqual(hindi.split('').flatMap((char) => [char.charCodeAt(0), char.charCodeAt(0)]))
    expect(hindiEvents.filter((event) => !event.keyUp)).toHaveLength(hindi.length)
    for (let index = 0; index < hindiEvents.length; index += 2) {
      expect(hindiEvents[index + 1].scanCode).toBe(hindiEvents[index].scanCode)
      expect(hindiEvents[index].keyUp).toBe(false)
      expect(hindiEvents[index + 1].keyUp).toBe(true)
    }
  })
  it('declares the full Win32 INPUT union for x64 SendInput', () => {
    const source = unicodeInputSource()
    expect(source).toContain('struct MOUSEINPUT')
    expect(source).toContain('[FieldOffset(0)]public MOUSEINPUT mi;')
    expect(source).toContain('[FieldOffset(0)]public KEYBDINPUT ki;')
    expect(source).toContain('Marshal.GetLastWin32Error()')
    expect(source).toContain('SendInput(2,new INPUT[]{down,up},size)')
    expect(source).toContain('System.Threading.Thread.Sleep(20)')
    expect(unicodeInputScript('a+b')).toContain("Add-Type -TypeDefinition $src")
  })
})
