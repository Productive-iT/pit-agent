import { spawn } from 'node:child_process'
import { findMcpServer } from '../src/lib/mcpSettings'
import type { McpServerConfig, McpSettings } from '../src/types'

const PROTOCOL_VERSION = '2025-03-26'
const MAX_OUTPUT_CHARS = 40_000
const MAX_TOOLS = 100

export type McpTool = { name: string; description?: string; inputSchema?: unknown }
type RpcResponse = { result?: any; error?: { code?: number; message?: string } }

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
    let timer: ReturnType<typeof setTimeout>
    const callId = requestId()
    const finish = (error?: Error, value?: RpcResponse) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill()
      if (error) reject(error)
      else resolve(value || {})
    }
    timer = setTimeout(() => finish(new Error(`MCP stdio server timed out after ${timeoutMs} ms.`)), timeoutMs)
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

async function httpRequest(server: McpServerConfig, method: string, params: Record<string, unknown>): Promise<RpcResponse> {
  const timeoutMs = server.timeoutMs || 15_000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(server.url!, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId(), method, params }),
      signal: controller.signal,
    })
    const body = await response.text()
    if (!response.ok) throw new Error(`MCP HTTP server returned ${response.status}.`)
    const parsed = JSON.parse(body) as RpcResponse
    if (parsed.error) rpcError(parsed)
    return parsed
  } catch (error: any) {
    if (error?.name === 'AbortError') throw new Error(`MCP HTTP server timed out after ${timeoutMs} ms.`)
    throw error
  } finally {
    clearTimeout(timer)
  }
}

async function request(server: McpServerConfig, method: string, params: Record<string, unknown>): Promise<RpcResponse> {
  return server.transport === 'stdio' ? stdioRequest(server, method, params) : httpRequest(server, method, params)
}

export async function listMcpTools(settings: McpSettings | undefined, serverId: unknown): Promise<McpTool[]> {
  if (settings?.enabled !== true) throw new Error('MCP is disabled. Enable it in Settings > Tool permissions.')
  const server = findMcpServer(settings, serverId)
  if (!server || server.enabled === false) throw new Error('The selected MCP server is not configured or enabled.')
  const response = await request(server, 'tools/list', {})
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
  const response = await request(server, 'tools/call', { name, arguments: args && typeof args === 'object' ? args : {} })
  if (!response.result) rpcError(response)
  return bounded(response.result)
}
