import { ipcMain, safeStorage, app, shell } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { CONNECTOR_CATALOG } from '../../src/lib/connectorsCatalog'
import { buildOAuthAuthorizationUrl, createPkcePair, discoverOAuthServer, exchangeOAuthCode, registerOAuthClient, revokeOAuthToken, refreshOAuthToken } from '../../src/lib/oauthPkce'
import { callMicrosoft365Graph, mapMicrosoft365NetworkError, MICROSOFT365_DEFAULT_TIMEOUT_MS, MICROSOFT365_SCOPES, resolveMicrosoft365AuthConfig, type Microsoft365Tool } from '../../src/lib/microsoft365'
import { loadRuntimeSettings } from './settings'

const tokenFile = () => path.join(app.getPath('userData'), 'connector-tokens.enc')
const pendingConnections = new Map<string, { server: http.Server; cancel: () => void }>()
async function readTokens(): Promise<Record<string, string>> {
  try {
    const raw = await fs.readFile(tokenFile(), 'utf8')
    if (!safeStorage.isEncryptionAvailable()) return {}
    return JSON.parse(safeStorage.decryptString(Buffer.from(raw, 'base64'))) as Record<string, string>
  } catch { return {} }
}
async function writeTokens(tokens: Record<string, string>) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('OS credential storage is unavailable')
  await fs.mkdir(path.dirname(tokenFile()), { recursive: true })
  await fs.writeFile(tokenFile(), safeStorage.encryptString(JSON.stringify(tokens)).toString('base64'), 'utf8')
}
export async function disconnectConnectorRecord(id: string, deps: { read: () => Promise<Record<string, string>>; write: (tokens: Record<string, string>) => Promise<void>; revoke: (endpoint: string, token: string, clientId: string) => Promise<void> } = { read: readTokens, write: writeTokens, revoke: revokeOAuthToken }): Promise<{ success: boolean; connected: boolean }> {
  const tokens = await deps.read(); const token = tokens[id]
  if (token) {
    try { const parsed = JSON.parse(token) as { revokeEndpoint?: string; accessToken?: string; clientId?: string }; if (parsed.revokeEndpoint && parsed.accessToken) await deps.revoke(parsed.revokeEndpoint, parsed.accessToken, parsed.clientId || 'pit-agent') } catch { /* local wipe remains authoritative */ }
  }
  delete tokens[id]; await deps.write(tokens); return { success: true, connected: false }
}
async function refreshStoredToken(id: string, force = false): Promise<string | undefined> {
  const tokens = await readTokens(); const raw = tokens[id]; if (!raw) return undefined
  const current = JSON.parse(raw) as { accessToken: string; refreshToken?: string; expiresAt?: number; tokenEndpoint?: string; clientId?: string }
  if (!current.refreshToken || !current.tokenEndpoint || (!force && (current.expiresAt || 0) > Date.now() + 60_000)) return current.accessToken
  const next = await refreshOAuthToken(current.tokenEndpoint, current.refreshToken, current.clientId || 'pit-agent-local')
  tokens[id] = JSON.stringify({ ...current, accessToken: next.access_token, refreshToken: next.refresh_token || current.refreshToken, expiresAt: Date.now() + (next.expires_in || 3600) * 1000 }); await writeTokens(tokens); return next.access_token
}

export function registerConnectorHandlers() {
  ipcMain.handle('connectors:catalog', () => CONNECTOR_CATALOG)
  ipcMain.handle('connectors:state', async () => {
    const tokens = await readTokens()
    return Object.keys(tokens).map((id) => ({ id, connected: true }))
  })
  ipcMain.handle('connectors:disconnect', async (_event, id: string) => {
    return disconnectConnectorRecord(id)
  })
  ipcMain.handle('connectors:connect', async (_event, id: string, endpoint?: string) => {
    const runtimeSettings = await loadRuntimeSettings()
    const m365 = id === 'microsoft365'
      ? resolveMicrosoft365AuthConfig({ clientId: runtimeSettings.microsoft365ClientId, tenant: runtimeSettings.microsoft365Tenant }, process.env)
      : null
    if (m365 && !m365.configured) return { success: false, error: m365.message }
    if (!endpoint && id !== 'microsoft365') return { success: false, error: `Configure an OAuth MCP endpoint for ${id} before connecting.` }
    try {
      const tenant = m365?.tenant || 'common'
      const oauthEndpoint = endpoint || `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/v2.0`
      const metadata = await discoverOAuthServer(oauthEndpoint, { timeoutMs: MICROSOFT365_DEFAULT_TIMEOUT_MS })
      const server = http.createServer()
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()) })
      const address = server.address(); if (!address || typeof address === 'string') throw new Error('Could not open loopback redirect')
      const redirectUri = `http://127.0.0.1:${address.port}/callback`; const state = randomBytes(24).toString('base64url'); const pkce = createPkcePair()
      const client = id === 'microsoft365'
        ? { client_id: String(m365!.clientId) }
        : metadata.registration_endpoint ? await registerOAuthClient(metadata.registration_endpoint, redirectUri) : { client_id: 'pit-agent-local' }
      const authorizationUrl = buildOAuthAuthorizationUrl({ authorizationEndpoint: metadata.authorization_endpoint, clientId: client.client_id, redirectUri, state, challenge: pkce.challenge, scope: Array.isArray((metadata as any).scopes_supported) ? (metadata as any).scopes_supported.join(' ') : undefined })
      const scopedAuthorizationUrl = id === 'microsoft365'
        ? buildOAuthAuthorizationUrl({ authorizationEndpoint: metadata.authorization_endpoint, clientId: client.client_id, redirectUri, state, challenge: pkce.challenge, scope: MICROSOFT365_SCOPES.join(' ') })
        : authorizationUrl
      const callback = new Promise<URL>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('OAuth authorization timed out')), 120_000)
        const cancel = () => { clearTimeout(timer); server.close(); reject(new Error('Cancelled')) }
        pendingConnections.set(id, { server, cancel })
        server.on('request', (request, response) => { const url = new URL(request.url || '/', redirectUri); if (url.pathname !== '/callback') { response.statusCode = 404; response.end(); return } if (url.searchParams.get('state') !== state) { response.statusCode = 400; response.end('Invalid state'); reject(new Error('OAuth state mismatch')); return } response.end('You can return to PIT Agent.'); clearTimeout(timer); pendingConnections.delete(id); server.close(); resolve(url) })
      })
      await shell.openExternal(scopedAuthorizationUrl)
      const result = await callback; server.close()
      const code = result.searchParams.get('code'); if (!code) throw new Error(result.searchParams.get('error') || 'OAuth authorization failed')
      const token = await exchangeOAuthCode(metadata.token_endpoint, code, pkce.verifier, client.client_id, redirectUri)
      const tokens = await readTokens(); tokens[id] = JSON.stringify({ accessToken: token.access_token, refreshToken: token.refresh_token, expiresAt: Date.now() + (token.expires_in || 3600) * 1000, tokenEndpoint: metadata.token_endpoint, revokeEndpoint: metadata.revocation_endpoint, clientId: client.client_id, mcpEndpoint: id === 'microsoft365' ? undefined : endpoint, graphEndpoint: id === 'microsoft365' ? 'https://graph.microsoft.com' : undefined }); await writeTokens(tokens)
      return { success: true, accountLabel: 'Connected account' }
    } catch (error) {
      pendingConnections.delete(id)
      const mapped = id === 'microsoft365' ? mapMicrosoft365NetworkError(error) : (error instanceof Error ? error : new Error('OAuth connection failed.'))
      return { success: false, error: mapped.message }
    }
  })
  ipcMain.handle('connectors:cancel', async (_event, id: string) => { const pending = pendingConnections.get(id); if (!pending) return { success: false, error: 'No connection is in progress.' }; pendingConnections.delete(id); pending.cancel(); return { success: true } })
  ipcMain.handle('connectors:test', async (_event, id: string) => { try { await refreshStoredToken(id); return { success: true, id, message: 'Connector test completed without exposing credentials.' } } catch (error) { return { success: false, id, error: error instanceof Error ? error.message : 'Connector test failed.' } } })
  ipcMain.handle('connectors:logs', async (_event, id: string) => ({ id, entries: ['Credential values are redacted.'] }))
}

export async function hasConnectedConnector(id: string): Promise<boolean> {
  const tokens = await readTokens(); return Boolean(tokens[id])
}

export async function callConnectedConnectorTool(id: string, toolName: string, args: unknown): Promise<string | undefined> {
  const tokens = await readTokens(); const raw = tokens[id]; if (!raw) return undefined
  const current = JSON.parse(raw) as { accessToken: string; refreshToken?: string; expiresAt?: number; tokenEndpoint?: string; clientId?: string; mcpEndpoint?: string; graphEndpoint?: string }
  if (id === 'microsoft365') {
    let accessToken = await refreshStoredToken(id) || current.accessToken
    try {
      return await callMicrosoft365Graph(toolName as Microsoft365Tool, (args && typeof args === 'object' ? args : {}) as Record<string, unknown>, { token: accessToken, baseUrl: current.graphEndpoint, timeoutMs: MICROSOFT365_DEFAULT_TIMEOUT_MS })
    } catch (error) {
      if (error instanceof Error && error.message.includes('authentication expired')) {
        accessToken = await refreshStoredToken(id, true) || accessToken
        return await callMicrosoft365Graph(toolName as Microsoft365Tool, (args && typeof args === 'object' ? args : {}) as Record<string, unknown>, { token: accessToken, baseUrl: current.graphEndpoint, timeoutMs: MICROSOFT365_DEFAULT_TIMEOUT_MS })
      }
      throw mapMicrosoft365NetworkError(error)
    }
  }
  if (!current.mcpEndpoint) return undefined
  const request = (accessToken: string) => fetch(current.mcpEndpoint!, { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: toolName, arguments: args && typeof args === 'object' ? args : {} } }) })
  let accessToken = await refreshStoredToken(id) || current.accessToken
  let response = await request(accessToken)
  if (response.status === 401) {
    accessToken = await refreshStoredToken(id, true) || accessToken
    response = await request(accessToken)
  }
  if (!response.ok) throw new Error(`Connector MCP server returned ${response.status}.`)
  const body = await response.json() as { result?: unknown; error?: { message?: string } }
  if (body.error) throw new Error(body.error.message || 'Connector MCP tool failed.')
  return JSON.stringify(body.result ?? {})
}
