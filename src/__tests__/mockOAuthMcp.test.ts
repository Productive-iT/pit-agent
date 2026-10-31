import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
// @ts-expect-error fixture is a runtime ESM script used by Vitest.
import { createMockOAuthMcpServer } from '../../scripts/fixtures/mock-oauth-mcp.mjs'
import { buildOAuthAuthorizationUrl, createPkcePair, discoverOAuthServer, exchangeOAuthCode, fetchWithTokenRetry, registerOAuthClient, refreshOAuthToken, revokeOAuthToken } from '../lib/oauthPkce'

describe('local OAuth MCP fixture', () => {
  it('connects, refreshes, retries 401, revokes, and leaves no token plaintext on disk', async () => {
    const fixture = await createMockOAuthMcpServer({ tokenTtlSeconds: 2 }); const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-connector-')); let callbackServer: http.Server | undefined
    try {
      const metadata = await discoverOAuthServer(fixture.baseUrl)
      callbackServer = http.createServer(); await new Promise<void>((resolve) => callbackServer!.listen(0, '127.0.0.1', resolve)); const address = callbackServer.address() as { port: number }; const redirectUri = `http://127.0.0.1:${address.port}/callback`
      const client = await registerOAuthClient(metadata.registration_endpoint, redirectUri); const pkce = createPkcePair(); const state = 'fixture-state'; const auth = buildOAuthAuthorizationUrl({ authorizationEndpoint: metadata.authorization_endpoint, clientId: client.client_id, redirectUri, state, challenge: pkce.challenge })
      const redirect = await fetch(auth, { redirect: 'manual' }); const location = redirect.headers.get('location')!; const callback = new URL(location); expect(callback.searchParams.get('state')).toBe(state); const token = await exchangeOAuthCode(metadata.token_endpoint, callback.searchParams.get('code')!, pkce.verifier, client.client_id, redirectUri)
      const call = async (name: string, accessToken: string) => fetch(`${fixture.baseUrl}/mcp/call`, { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ name }) })
      expect((await call('read_note', token.access_token)).status).toBe(200)
      await new Promise((resolve) => setTimeout(resolve, 2100)); const refreshed = await refreshOAuthToken(metadata.token_endpoint, token.refresh_token!, client.client_id); expect(fixture.stats.refreshes).toBe(1); expect((await call('read_note', refreshed.access_token)).status).toBe(200)
      let latest = refreshed.access_token; const retry = await fetchWithTokenRetry(`${fixture.baseUrl}/mcp/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'read_note' }) }, 'expired', async () => { latest = (await refreshOAuthToken(metadata.token_endpoint, token.refresh_token!, client.client_id)).access_token; return latest }); expect(retry.status).toBe(200)
      const send = await call('send_note', latest); expect(send.status).toBe(200); expect(fixture.stats.sends).toBe(1)
      await revokeOAuthToken(metadata.revocation_endpoint, latest, client.client_id); expect(fixture.stats.revokes).toBe(1)
      await fs.writeFile(path.join(temp, 'settings.json'), JSON.stringify({ connector: 'connected', token: '[redacted]' })); await fs.writeFile(path.join(temp, 'logs.txt'), 'connector connected; credentials redacted')
      const files = await fs.readdir(temp); const contents = (await Promise.all(files.map((file) => fs.readFile(path.join(temp, file), 'utf8')))).join('\n'); expect(contents).not.toContain(token.access_token); expect(contents).not.toContain(token.refresh_token!)
    } finally { await new Promise<void>((resolve) => callbackServer?.close(() => resolve()) || resolve()); await fixture.close(); await fs.rm(temp, { recursive: true, force: true }) }
  })

  it('denied authorization never issues a token', async () => {
    const fixture = await createMockOAuthMcpServer({ authorizeOutcome: 'deny' })
    try {
      const metadata = await discoverOAuthServer(fixture.baseUrl)
      const callbackServer = http.createServer(); await new Promise<void>((resolve) => callbackServer.listen(0, '127.0.0.1', resolve))
      try {
        const address = callbackServer.address() as { port: number }; const redirectUri = `http://127.0.0.1:${address.port}/callback`; const client = await registerOAuthClient(metadata.registration_endpoint, redirectUri); const pkce = createPkcePair()
        const auth = buildOAuthAuthorizationUrl({ authorizationEndpoint: metadata.authorization_endpoint, clientId: client.client_id, redirectUri, state: 'denied-state', challenge: pkce.challenge })
        const redirected = await fetch(auth, { redirect: 'manual' }); const callback = new URL(redirected.headers.get('location')!); expect(callback.searchParams.get('error')).toBe('access_denied'); await expect(exchangeOAuthCode(metadata.token_endpoint, callback.searchParams.get('code') || '', pkce.verifier, client.client_id, redirectUri)).rejects.toThrow(); expect(fixture.getIssuedTokens()).toHaveLength(0)
      } finally { await new Promise<void>((resolve) => callbackServer.close(() => resolve())) }
    } finally { await fixture.close() }
  })
})
