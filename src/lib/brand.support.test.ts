import { describe, expect, it } from 'vitest'
import { SUPPORT_URL, supportDonateHref } from './brand'

describe('supportDonateHref', () => {
  it('hides the support link when the configured URL is empty', () => {
    expect(SUPPORT_URL).toBe('')
    expect(supportDonateHref('')).toBeNull()
    expect(supportDonateHref('   ')).toBeNull()
  })

  it('accepts only http(s) support URLs and rejects junk', () => {
    expect(supportDonateHref('https://example.test/support')).toBe('https://example.test/support')
    expect(supportDonateHref('http://localhost:3000/thanks')).toBe('http://localhost:3000/thanks')
    expect(supportDonateHref('javascript:alert(1)')).toBeNull()
    expect(supportDonateHref('not a url')).toBeNull()
  })
})
