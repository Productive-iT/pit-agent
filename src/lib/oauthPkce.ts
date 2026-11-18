import { createHash, randomBytes } from 'node:crypto'

export function createPkcePair() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge, method: 'S256' as const }
}

export function buildOAuthAuthorizationUrl(input: { authorizationEndpoint: string; clientId: string; redirectUri: string; state: string; challenge: string; scope?: string }) {
  const url = new URL(input.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', input.clientId)
  url.searchParams.set('redirect_uri', input.redirectUri)
  url.searchParams.set('state', input.state)
  url.searchParams.set('code_challenge', input.challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  if (input.scope) url.searchParams.set('scope', input.scope)
  return url.toString()
}

export async function discoverOAuthServer(baseUrl: string, options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}): Promise<Record<string, string>> {
  const base = new URL(baseUrl)
  const fetchImpl = options.fetchImpl || fetch
  const timeoutMs = options.timeoutMs ?? 15_000
  let lastError: unknown
  for (const suffix of ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
    try {
      const response = await fetchImpl(new URL(suffix, base), { signal: AbortSignal.timeout(timeoutMs) })
      if (response.ok) return await response.json() as Record<string, string>
    } catch (error) {
      lastError = error
    }
  }
  if (lastError && /aborted|timeout|TimedOut|network|fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|AbortError/i.test(lastError instanceof Error ? lastError.message : String(lastError))) {
    throw new Error('OAuth discovery timed out or Microsoft identity is unreachable.')
  }
  throw new Error('OAuth discovery failed')
}

export async function registerOAuthClient(registrationEndpoint: string, redirectUri: string, clientName = 'PIT Agent'): Promise<{ client_id: string; client_secret?: string }> {
  const response = await fetch(registrationEndpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: clientName, redirect_uris: [redirectUri], response_types: ['code'], grant_types: ['authorization_code', 'refresh_token'], token_endpoint_auth_method: 'none' }) })
  if (!response.ok) throw new Error(`OAuth client registration failed (${response.status})`)
  const value = await response.json() as { client_id?: string; client_secret?: string }
  if (!value.client_id) throw new Error('OAuth registration did not return a client id')
  return { client_id: value.client_id, ...(value.client_secret ? { client_secret: value.client_secret } : {}) }
}

export async function exchangeOAuthCode(tokenEndpoint: string, code: string, verifier: string, clientId: string, redirectUri: string) {
  const response = await fetch(tokenEndpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirectUri }) })
  if (!response.ok) throw new Error(`OAuth code exchange failed (${response.status})`)
  return await response.json() as { access_token: string; refresh_token?: string; expires_in?: number; token_type?: string }
}

export async function refreshOAuthToken(tokenEndpoint: string, refreshToken: string, clientId: string) {
  const response = await fetch(tokenEndpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }) })
  if (!response.ok) throw new Error(`OAuth refresh failed (${response.status})`)
  return await response.json() as { access_token: string; refresh_token?: string; expires_in?: number; token_type?: string }
}

export async function revokeOAuthToken(revokeEndpoint: string, token: string, clientId: string) {
  const response = await fetch(revokeEndpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token, client_id: clientId }) })
  if (!response.ok && response.status !== 404) throw new Error(`OAuth revoke failed (${response.status})`)
}

export async function fetchWithTokenRetry(input: RequestInfo | URL, init: RequestInit, token: string, refresh: () => Promise<string>) {
  const first = await fetch(input, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${token}` } })
  if (first.status !== 401) return first
  const nextToken = await refresh()
  return fetch(input, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${nextToken}` } })
}
