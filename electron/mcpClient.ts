import { spawn } from 'node:child_process'
import { findMcpServer } from '../src/lib/mcpSettings'
import type { McpServerConfig, McpSettings } from '../src/types'

const PROTOCOL_VERSION = '2025-03-26'
const MAX_OUTPUT_CHARS = 40_000
const MAX_TOOLS = 100

export type McpTool = { name: string; description?: string; inputSchema?: unknown }
type RpcResponse = { result?: any; error?: { code?: number; message?: string } }
const SSE_RECONNECT_LIMIT = 3
const SSE_BACKOFF_MS = 50

function bounded(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  return text.slice(0, MAX_OUTPUT_CHARS)
}

function rpcError(response: RpcResponse): never {
  throw new Error(response.error?.message || 'MCP server returned an invalid response.')
}

function requestId(): number {
  return Math.floor(Math.random() * 1_000_000_000)
}

async function stdioRequest(server: McpServerConfig, method: string, params: Record<string, unknown>): Promise<RpcResponse> {
  const timeoutMs = server.timeoutMs || 15_000
  return await new Promise<RpcResponse>((resolve, reject) => {
    const child = spawn(server.command!, server.args || [], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let buffer = ''
    let diagnostics = ''
    let settled = false
    const callId = requestId()
    const finish = (error?: Error, value?: RpcResponse) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill()
      if (error) reject(error)
      else resolve(value || {})
    }
    const timer = setTimeout(() => finish(new Error(`MCP stdio server timed out after ${timeoutMs} ms.`)), timeoutMs)
    child.once('error', (error) => finish(error))
    child.once('exit', (code) => { if (!settled && code !== 0) finish(new Error(`MCP stdio server exited with code ${code}${diagnostics ? `: ${diagnostics.slice(0, 2000)}` : ''}.`)) })
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk)
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const response = JSON.parse(line) as RpcResponse
          if (response.error || response.result) {
            try {
              const envelope = JSON.parse(line) as { id?: number } & RpcResponse
              if (envelope.id === callId) finish(undefined, response)
            } catch { /* Ignore malformed diagnostics. */ }
          }
        } catch { /* Ignore non-JSON diagnostics on stdout. */ }
      }
    })
    child.stderr.on('data', (chunk) => { diagnostics += String(chunk) })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: requestId(), method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'PIT Agent', version: '1.2.0' } } }) + '\n')
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n')
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: callId, method, params }) + '\n')
  })
}

async function httpRequest(server: McpServerConfig, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<RpcResponse> {
  const timeoutMs = server.timeoutMs || 15_000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(server.url!, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId(), method, params }),
    signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
    })
    const body = await response.text()
    if (!response.ok) throw new Error(`MCP HTTP server returned ${response.status}.`)
    const parsed = JSON.parse(body) as RpcResponse
    if (parsed.error) rpcError(parsed)
    return parsed
  } catch (error: any) {
    if (error?.name === 'AbortError') throw new Error(`MCP HTTP server timed out after ${timeoutMs} ms.`, { cause: error })
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function endpointFromEvent(event: string, data: string, baseUrl: string): string {
  if (event !== 'endpoint') throw new Error(`MCP SSE server sent unexpected event '${event || 'message'}'.`)
  const value = data.trim()
  if (!value) throw new Error('MCP SSE endpoint event was empty.')
  try {
    const endpoint = new URL(value, baseUrl)
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new Error('MCP SSE endpoint must use HTTP(S).')
    return endpoint.toString()
  } catch (error) {
    throw new Error(`MCP SSE endpoint event was malformed: ${error instanceof Error ? error.message : 'invalid URL'}`, { cause: error })
  }
}

async function openSseEndpoint(server: McpServerConfig, signal: AbortSignal): Promise<{ endpoint: string; close: () => void }> {
  const response = await fetch(server.url!, { headers: { accept: 'text/event-stream' }, signal })
  if (!response.ok || !response.body) throw new Error(`MCP SSE connection returned ${response.status}.`)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let event = ''
  let data: string[] = []
  const close = () => { void reader.cancel().catch(() => {}) }
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) throw new Error('MCP SSE connection closed before endpoint event.')
      buffer += decoder.decode(chunk.value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (line === '') {
          if (data.length || event) return { endpoint: endpointFromEvent(event, data.join('\n'), server.url!), close }
          event = ''; data = []; continue
        }
        if (line.startsWith(':')) continue
        const colon = line.indexOf(':')
        const field = colon >= 0 ? line.slice(0, colon) : line
        const value = colon >= 0 ? line.slice(colon + 1).replace(/^ /, '') : ''
        if (field === 'event') event = value
        if (field === 'data') data.push(value)
      }
    }
  } catch (error) { close(); throw error }
}

async function sseRequest(server: McpServerConfig, method: string, params: Record<string, unknown>, outerSignal?: AbortSignal): Promise<RpcResponse> {
  const timeoutMs = server.timeoutMs || 15_000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const signal = outerSignal ? AbortSignal.any([controller.signal, outerSignal]) : controller.signal
  let lastError: unknown
  try {
    for (let attempt = 0; attempt <= SSE_RECONNECT_LIMIT; attempt += 1) {
      if (signal.aborted) throw new Error('MCP SSE request cancelled.')
      try {
        const connection = await openSseEndpoint(server, signal)
        const post = async (rpcMethod: string, rpcParams: Record<string, unknown>) => {
          const response = await fetch(connection.endpoint, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: requestId(), method: rpcMethod, params: rpcParams }), signal })
          if (!response.ok) throw new Error(`MCP SSE message endpoint returned ${response.status}.`)
          const body = await response.text()
          if (!body.trim()) return {}
          try { return JSON.parse(body) as RpcResponse } catch { throw new Error('MCP SSE message response was malformed.') }
        }
        const initialized = await post('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'PIT Agent', version: '1.2.0' } })
        if (initialized.error) rpcError(initialized)
        await post('notifications/initialized', {})
        const result = await post(method, params)
        connection.close()
        return result
      } catch (error) {
        lastError = error
        if (signal.aborted) throw new Error('MCP SSE request cancelled.', { cause: error })
        if (attempt >= SSE_RECONNECT_LIMIT) break
        await new Promise<void>((resolve) => setTimeout(resolve, SSE_BACKOFF_MS * 2 ** attempt))
      }
    }
    throw new Error(`MCP SSE request failed after ${SSE_RECONNECT_LIMIT} reconnects: ${lastError instanceof Error ? lastError.message : 'unknown error'}`)
  } catch (error: any) {
    if (error?.name === 'AbortError') throw new Error(`MCP SSE server timed out after ${timeoutMs} ms.`, { cause: error })
    throw error
  } finally { clearTimeout(timer); controller.abort() }
}

export async function requestMcp(server: McpServerConfig, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<RpcResponse> {
  return server.transport === 'stdio' ? stdioRequest(server, method, params) : server.transport === 'sse' ? sseRequest(server, method, params, signal) : httpRequest(server, method, params, signal)
}

export async function listMcpTools(settings: McpSettings | undefined, serverId: unknown): Promise<McpTool[]> {
  if (settings?.enabled !== true) throw new Error('MCP is disabled. Enable it in Settings > Tool permissions.')
  const server = findMcpServer(settings, serverId)
  if (!server || server.enabled === false) throw new Error('The selected MCP server is not configured or enabled.')
  const response = await requestMcp(server, 'tools/list', {})
  if (!response.result) rpcError(response)
  const tools = Array.isArray(response.result.tools) ? response.result.tools : []
  return tools.slice(0, MAX_TOOLS).map((tool: any) => ({ name: bounded(tool?.name), description: bounded(tool?.description), inputSchema: tool?.inputSchema }))
}

export async function callMcpTool(settings: McpSettings | undefined, serverId: unknown, toolName: unknown, args: unknown): Promise<string> {
  if (settings?.enabled !== true) throw new Error('MCP is disabled. Enable it in Settings > Tool permissions.')
  const server = findMcpServer(settings, serverId)
  if (!server || server.enabled === false) throw new Error('The selected MCP server is not configured or enabled.')
  const name = typeof toolName === 'string' ? toolName.trim().slice(0, 160) : ''
  if (!name) throw new Error('MCP tool name is required.')
  const response = await requestMcp(server, 'tools/call', { name, arguments: args && typeof args === 'object' ? args : {} })
  if (!response.result) rpcError(response)
  return bounded(response.result)
}
