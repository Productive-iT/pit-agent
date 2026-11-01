import type { McpServerConfig, McpServerTransport, McpSettings } from '../types'

const MAX_SERVERS = 20
const MAX_ARGS = 32
const MAX_TEXT = 240
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 60_000

function boundedText(value: unknown, max = MAX_TEXT): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function validHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
  } catch {
    return false
  }
}

export function normalizeMcpServer(input: unknown): McpServerConfig | null {
  if (!input || typeof input !== 'object') return null
  const value = input as Record<string, unknown>
  const id = boundedText(value.id, 80).replace(/[^a-zA-Z0-9._-]/g, '-')
  const name = boundedText(value.name) || id
  const transport = value.transport === 'stdio' || value.transport === 'http' || value.transport === 'sse' ? value.transport as McpServerTransport : null
  if (!id || !transport) return null
  const timeoutMs = Number.isFinite(Number(value.timeoutMs))
    ? Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(Number(value.timeoutMs))))
    : 15_000
  if (transport === 'stdio') {
    const command = boundedText(value.command)
    if (!command) return null
    const args = Array.isArray(value.args) ? value.args.filter((arg): arg is string => typeof arg === 'string').map((arg) => arg.slice(0, MAX_TEXT)).slice(0, MAX_ARGS) : []
    return { id, name, transport, command, args, enabled: value.enabled !== false, timeoutMs }
  }
  const url = boundedText(value.url)
  if (!validHttpUrl(url)) return null
  return { id, name, transport, url, enabled: value.enabled !== false, timeoutMs }
}

export function normalizeMcpSettings(input: unknown): McpSettings {
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const seen = new Set<string>()
  const servers = (Array.isArray(value.servers) ? value.servers : [])
    .map(normalizeMcpServer)
    .filter((server): server is McpServerConfig => Boolean(server))
    .filter((server) => !seen.has(server.id) && seen.add(server.id))
    .slice(0, MAX_SERVERS)
  return { enabled: value.enabled === true, servers }
}

export function findMcpServer(settings: McpSettings | undefined, id: unknown): McpServerConfig | null {
  const serverId = typeof id === 'string' ? id : ''
  return normalizeMcpSettings(settings).servers?.find((server) => server.id === serverId) || null
}

export const MCP_LIMITS = { MAX_SERVERS, MAX_ARGS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS }
