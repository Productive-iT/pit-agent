import { describe, expect, it } from 'vitest'
import { SUPPORT_URL, supportDonateHref } from './brand'
import { isExternalWebUrl } from '../../electron/navigation'

describe('supportDonateHref', () => {
  it('uses the production https support URL (not a placeholder)', () => {
    expect(SUPPORT_URL).toBe('https://productiveit.in/support/')
    expect(SUPPORT_URL.startsWith('https://')).toBe(true)
    expect(SUPPORT_URL).not.toMatch(/example\.com|#|TODO|^\/$/)
    expect(supportDonateHref()).toBe('https://productiveit.in/support/')
  })

  it('hides the support link only when the configured URL is empty', () => {
    expect(supportDonateHref('')).toBeNull()
    expect(supportDonateHref('   ')).toBeNull()
  })

  it('accepts only http(s) support URLs and rejects junk', () => {
    expect(supportDonateHref('https://example.test/support')).toBe('https://example.test/support')
    expect(supportDonateHref('http://localhost:3000/thanks')).toBe('http://localhost:3000/thanks')
    expect(supportDonateHref('javascript:alert(1)')).toBeNull()
    expect(supportDonateHref('not a url')).toBeNull()
  })

  it('is allowed through the main-window openExternal handoff gate', () => {
    expect(isExternalWebUrl(SUPPORT_URL)).toBe(true)
  })
})
