import { describe, expect, it } from 'vitest'
import { CONNECTOR_CATALOG, validateConnectorCatalog } from '../lib/connectorsCatalog'
import { buildOAuthAuthorizationUrl, createPkcePair } from '../lib/oauthPkce'

describe('connector catalog', () => {
  it('contains the curated entries and validates its schema', () => {
    expect(validateConnectorCatalog(CONNECTOR_CATALOG)).toBe(true)
    expect(CONNECTOR_CATALOG.map((entry) => entry.id)).toEqual(['github', 'google', 'slack', 'notion', 'filesystem', 'fetch'])
  })
  it('creates S256 PKCE authorization requests without secrets', () => {
    const pair = createPkcePair()
    const url = buildOAuthAuthorizationUrl({ authorizationEndpoint: 'https://example.test/authorize', clientId: 'client', redirectUri: 'http://127.0.0.1:1234/callback', state: 'state', challenge: pair.challenge })
    expect(url).toContain('code_challenge_method=S256')
    expect(url).not.toContain('token')
  })
})
