import { describe, expect, it, vi } from 'vitest'
import { buildOAuthAuthorizationUrl, createPkcePair, fetchWithTokenRetry } from '../lib/oauthPkce'

describe('OAuth 2.1 PKCE helpers', () => {
  it('uses a verifier-derived S256 challenge', () => {
    const pair = createPkcePair()
    expect(pair.verifier.length).toBeGreaterThan(40)
    expect(buildOAuthAuthorizationUrl({ authorizationEndpoint: 'https://example.test/auth', clientId: 'c', redirectUri: 'http://127.0.0.1:123/callback', state: 's', challenge: pair.challenge })).toContain('code_challenge_method=S256')
  })
  it('refreshes and retries once after a 401', async () => {
    let calls = 0
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('', { status: 401 })).mockResolvedValueOnce(new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const response = await fetchWithTokenRetry('https://example.test', {}, 'expired', async () => { calls++; return 'fresh' })
    expect(calls).toBe(1)
    expect(response.status).toBe(200)
    vi.unstubAllGlobals()
  })
})
