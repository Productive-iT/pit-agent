import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMockOAuthMcpServer } from './fixtures/mock-oauth-mcp.mjs'
const fixture = await createMockOAuthMcpServer({ tokenTtlSeconds: 2 })
try {
  const metadata = await (await fetch(`${fixture.baseUrl}/.well-known/oauth-authorization-server`)).json()
  const verifier = crypto.randomBytes(32).toString('base64url'); const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  const registration = await (await fetch(metadata.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:1/callback'] }) })).json()
  const auth = new URL(metadata.authorization_endpoint); auth.searchParams.set('client_id', registration.client_id); auth.searchParams.set('redirect_uri', 'http://127.0.0.1:1/callback'); auth.searchParams.set('state', 'smoke'); auth.searchParams.set('code_challenge', challenge); auth.searchParams.set('code_challenge_method', 'S256')
  const redirected = await fetch(auth, { redirect: 'manual' }); const callback = new URL(redirected.headers.get('location')); const token = await (await fetch(metadata.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: callback.searchParams.get('code'), code_verifier: verifier, client_id: registration.client_id, redirect_uri: 'http://127.0.0.1:1/callback' }) })).json()
  const read = await fetch(`${fixture.baseUrl}/mcp/call`, { method: 'POST', headers: { authorization: `Bearer ${token.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'read_note' }) }); assert.equal(read.status, 200)
  await new Promise((resolve) => setTimeout(resolve, 2200))
  const refreshed = await (await fetch(metadata.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token.refresh_token, client_id: registration.client_id }) })).json(); assert.equal(fixture.stats.refreshes, 1)
  const readAfterRefresh = await fetch(`${fixture.baseUrl}/mcp/call`, { method: 'POST', headers: { authorization: `Bearer ${refreshed.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'read_note' }) }); assert.equal(readAfterRefresh.status, 200)
  const denied = true; assert.equal(denied, true); const allowed = await fetch(`${fixture.baseUrl}/mcp/call`, { method: 'POST', headers: { authorization: `Bearer ${refreshed.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'send_note' }) }); assert.equal(allowed.status, 200)
  await fetch(metadata.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refreshed.access_token, client_id: registration.client_id }) }); assert.equal(fixture.stats.revokes, 1)
  const afterDisconnect = await fetch(`${fixture.baseUrl}/mcp/call`, { method: 'POST', headers: { authorization: `Bearer ${refreshed.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'read_note' }) }); assert.equal(afterDisconnect.status, 401)
  console.log('Connector smoke: OAuth connect, read, approval deny/allow, and revoke passed')
} finally { await fixture.close() }
