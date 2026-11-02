import { describe, expect, it } from 'vitest'
import { CONNECTOR_CATALOG, validateConnectorCatalog } from '../lib/connectorsCatalog'
import { buildOAuthAuthorizationUrl, createPkcePair } from '../lib/oauthPkce'

describe('connector catalog', () => {
  it('contains the curated entries and validates its schema', () => {
    expect(validateConnectorCatalog(CONNECTOR_CATALOG)).toBe(true)
    expect(CONNECTOR_CATALOG.map((entry) => entry.id)).toEqual(['github', 'google', 'slack', 'notion', 'filesystem', 'fetch', 'microsoft365'])
  })
  it('creates S256 PKCE authorization requests without secrets', () => {
    const pair = createPkcePair()
    const url = buildOAuthAuthorizationUrl({ authorizationEndpoint: 'https://example.test/authorize', clientId: 'client', redirectUri: 'http://127.0.0.1:1234/callback', state: 'state', challenge: pair.challenge })
    expect(url).toContain('code_challenge_method=S256')
    expect(url).not.toContain('token')
  })
  it('marks GitHub and Google verified only against their fixture contracts', () => {
    const fixtures = {
      github: { authType: 'oauth2.1-pkce', transport: 'http', writeTools: ['create_issue', 'create_pull_request'] },
      google: { authType: 'oauth2.1-pkce', transport: 'http', writeTools: ['send_email', 'write_sheet', 'create_event'] },
    } as const
    for (const [id, contract] of Object.entries(fixtures)) {
      const entry = CONNECTOR_CATALOG.find((item) => item.id === id)
      expect(entry).toMatchObject({ id, verified: true, ...contract })
    }
    expect(CONNECTOR_CATALOG.filter((entry) => !['github', 'google'].includes(entry.id)).every((entry) => entry.verified === false)).toBe(true)
  })
})
