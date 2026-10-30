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

export async function discoverOAuthServer(baseUrl: string): Promise<Record<string, string>> {
  const base = new URL(baseUrl)
  for (const suffix of ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
    const response = await fetch(new URL(suffix, base))
    if (response.ok) return await response.json() as Record<string, string>
  }
  throw new Error('OAuth discovery failed')
}
