/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Workspace-local `.agents/mcp.json` discovery, strict validation, and
 * hash-pinned per-workspace approval.
 *
 * Security model:
 * - Reads only `<active workspace>/.agents/mcp.json` with real-path containment.
 * - Off by default: no repo server connects until the file hash is approved.
 * - Approval is keyed by the normalized workspace path and the SHA-256 hash of
 *   the file. A changed file makes the stored approval stale.
 * - Pure Node (no Electron imports) so it can be unit tested against temp folders.
 */
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { MCP_LIMITS, normalizeMcpServer, normalizeMcpSettings } from '../src/lib/mcpSettings'
import type { McpServerConfig, McpSettings, RepoMcpConfigStatus, RepoMcpServerDetail } from '../src/types'

export const REPO_MCP_CONFIG_RELATIVE = '.agents/mcp.json'
export const MAX_REPO_MCP_CONFIG_BYTES = 64 * 1024
export const REPO_MCP_PREFIX = 'repo.'
export const REPO_MCP_APPROVAL_FILE = 'repo-mcp-approvals.json'

const MAX_APPROVALS = 200
const MAX_APPROVAL_FILE_BYTES = 1_000_000

const TOP_LEVEL_KEYS = new Set(['servers'])
const SERVER_KEYS = new Set(['id', 'name', 'transport', 'command', 'args', 'url', 'timeoutMs', 'enabled'])
const SERVER_ID = /^[A-Za-z0-9._-]{1,64}$/
const SHA256_HEX = /^[a-f0-9]{64}$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeWorkspaceKey(workspace: string): string {
  const resolved = path.resolve(workspace).replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isInside(root: string, file: string): boolean {
  const rel = path.relative(root, file)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export function repoMcpApprovalFile(userData: string): string {
  return path.join(userData, REPO_MCP_APPROVAL_FILE)
}

export type RepoMcpParseResult = { ok: true; servers: McpServerConfig[] } | { ok: false; error: string }

/** Strict schema validation matching the app's credential-free MCP server type. */
export function parseRepoMcpConfig(input: string | unknown): RepoMcpParseResult {
  let value: unknown = input
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input)
    } catch {
      return { ok: false, error: `${REPO_MCP_CONFIG_RELATIVE} is not valid JSON.` }
    }
  }
  if (!isPlainObject(value)) return { ok: false, error: `${REPO_MCP_CONFIG_RELATIVE} must be a JSON object with a "servers" array.` }
  const unknownTop = Object.keys(value).find((key) => !TOP_LEVEL_KEYS.has(key))
  if (unknownTop) return { ok: false, error: `${REPO_MCP_CONFIG_RELATIVE} has unsupported field "${unknownTop}". Only "servers" is allowed.` }
  if (!Array.isArray(value.servers)) return { ok: false, error: `${REPO_MCP_CONFIG_RELATIVE} must contain a "servers" array.` }
  if (value.servers.length === 0) return { ok: false, error: `${REPO_MCP_CONFIG_RELATIVE} has no servers.` }
  if (value.servers.length > MCP_LIMITS.MAX_SERVERS) {
    return { ok: false, error: `${REPO_MCP_CONFIG_RELATIVE} has more than ${MCP_LIMITS.MAX_SERVERS} servers.` }
  }

  const servers: McpServerConfig[] = []
  const seen = new Set<string>()
  for (let index = 0; index < value.servers.length; index++) {
    const entry = value.servers[index]
    const label = `servers[${index}]`
    if (!isPlainObject(entry)) return { ok: false, error: `${label} must be an object.` }
    const unknownKey = Object.keys(entry).find((key) => !SERVER_KEYS.has(key))
    if (unknownKey) return { ok: false, error: `${label} has unsupported field "${unknownKey}".` }
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!id || !SERVER_ID.test(id)) {
      return { ok: false, error: `${label} needs an id with 1-64 letters, digits, ".", "_" or "-".` }
    }
    if (seen.has(id)) return { ok: false, error: `${label} repeats the server id "${id}".` }
    seen.add(id)
    if (entry.transport !== 'stdio' && entry.transport !== 'http' && entry.transport !== 'sse') {
      return { ok: false, error: `${label} uses an unsupported transport ${JSON.stringify(entry.transport ?? null)}. Use "stdio", "http", or "sse".` }
    }
    if (entry.name !== undefined && (typeof entry.name !== 'string' || !entry.name.trim())) {
      return { ok: false, error: `${label} needs a non-empty name when "name" is set.` }
    }
    if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
      return { ok: false, error: `${label} has a non-boolean "enabled" value.` }
    }
    if (entry.timeoutMs !== undefined && (typeof entry.timeoutMs !== 'number' || !Number.isFinite(entry.timeoutMs))) {
      return { ok: false, error: `${label} has an invalid "timeoutMs" value.` }
    }
    if (entry.transport === 'stdio') {
      if (entry.url !== undefined) return { ok: false, error: `${label} uses stdio and must not set "url".` }
      if (typeof entry.command !== 'string' || !entry.command.trim()) {
        return { ok: false, error: `${label} needs a non-empty "command" for stdio.` }
      }
      if (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.some((arg) => typeof arg !== 'string'))) {
        return { ok: false, error: `${label} has a non-string entry in "args".` }
      }
    } else {
      if (entry.command !== undefined || entry.args !== undefined) {
        return { ok: false, error: `${label} uses ${entry.transport} and must not set "command" or "args".` }
      }
      if (typeof entry.url !== 'string' || !entry.url.trim()) {
        return { ok: false, error: `${label} needs a credential-free "url" for ${entry.transport}.` }
      }
    }
    const normalized = normalizeMcpServer({ ...entry, id, transport: entry.transport })
    if (!normalized) {
      return { ok: false, error: `${label} is not a valid ${entry.transport} server. Use a local command or a credential-free HTTP(S) URL.` }
    }
    servers.push(normalized)
  }
  return { ok: true, servers }
}

export type RepoMcpReadResult = {
  exists: boolean
  valid: boolean
  error?: string
  hash?: string
  servers: McpServerConfig[]
  configPath: string
}

/** Read the bounded `.agents/mcp.json` file inside the workspace with real-path containment. */
export async function readRepoMcpConfig(workspace: string): Promise<RepoMcpReadResult> {
  const root = path.resolve(workspace)
  const configPath = path.join(root, '.agents', 'mcp.json')
  const realRoot = await fs.promises.realpath(root).catch(() => root)
  try {
    await fs.promises.lstat(configPath)
  } catch (error: any) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { exists: false, valid: false, servers: [], configPath }
    return { exists: false, valid: false, error: `Could not inspect ${REPO_MCP_CONFIG_RELATIVE}: ${error?.message || error}`, servers: [], configPath }
  }
  const real = await fs.promises.realpath(configPath).catch(() => '')
  if (!real || !isInside(realRoot, real)) {
    return { exists: true, valid: false, error: `${REPO_MCP_CONFIG_RELATIVE} resolves outside the active workspace through a symlink or junction. It was not loaded.`, servers: [], configPath }
  }
  let stat: fs.Stats
  try {
    stat = await fs.promises.stat(real)
  } catch (error: any) {
    return { exists: true, valid: false, error: `Could not read ${REPO_MCP_CONFIG_RELATIVE}: ${error?.message || error}`, servers: [], configPath }
  }
  if (!stat.isFile()) return { exists: true, valid: false, error: `${REPO_MCP_CONFIG_RELATIVE} must be a regular file.`, servers: [], configPath }
  if (stat.size > MAX_REPO_MCP_CONFIG_BYTES) {
    return { exists: true, valid: false, error: `${REPO_MCP_CONFIG_RELATIVE} exceeds the 64 KB size limit and was not loaded.`, servers: [], configPath }
  }
  let buffer: Buffer
  try {
    buffer = await fs.promises.readFile(real)
  } catch (error: any) {
    return { exists: true, valid: false, error: `Could not read ${REPO_MCP_CONFIG_RELATIVE}: ${error?.message || error}`, servers: [], configPath }
  }
  if (buffer.length > MAX_REPO_MCP_CONFIG_BYTES) {
    return { exists: true, valid: false, error: `${REPO_MCP_CONFIG_RELATIVE} exceeds the 64 KB size limit and was not loaded.`, servers: [], configPath }
  }
  const hash = crypto.createHash('sha256').update(buffer).digest('hex')
  const parsed = parseRepoMcpConfig(buffer.toString('utf8'))
  if (!parsed.ok) return { exists: true, valid: false, error: parsed.error, hash, servers: [], configPath }
  return { exists: true, valid: true, hash, servers: parsed.servers, configPath }
}

export type RepoMcpApprovalRecord = { configHash: string; approvedAt: number }
export type RepoMcpApprovalStore = { version: 1; approvals: Record<string, RepoMcpApprovalRecord> }

export async function loadRepoMcpApprovals(file: string): Promise<RepoMcpApprovalStore> {
  try {
    const stat = await fs.promises.stat(file)
    if (!stat.isFile() || stat.size > MAX_APPROVAL_FILE_BYTES) return { version: 1, approvals: {} }
    const raw = JSON.parse(await fs.promises.readFile(file, 'utf8'))
    const approvals: Record<string, RepoMcpApprovalRecord> = {}
    if (isPlainObject(raw) && isPlainObject(raw.approvals)) {
      for (const [key, value] of Object.entries(raw.approvals)) {
        if (Object.keys(approvals).length >= MAX_APPROVALS) break
        if (!key || !isPlainObject(value)) continue
        const configHash = value.configHash
        if (typeof configHash !== 'string' || !SHA256_HEX.test(configHash)) continue
        const approvedAt = Number(value.approvedAt)
        approvals[key] = { configHash, approvedAt: Number.isFinite(approvedAt) && approvedAt > 0 ? approvedAt : Date.now() }
      }
    }
    return { version: 1, approvals }
  } catch {
    return { version: 1, approvals: {} }
  }
}

async function writeRepoMcpApprovals(file: string, store: RepoMcpApprovalStore): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  await fs.promises.writeFile(tmp, JSON.stringify(store, null, 2), 'utf8')
  await fs.promises.rename(tmp, file)
}

export async function approveRepoMcpWorkspace(file: string, workspace: string, configHash: string): Promise<RepoMcpApprovalRecord> {
  if (!SHA256_HEX.test(configHash)) throw new Error('Invalid .agents/mcp.json hash.')
  const store = await loadRepoMcpApprovals(file)
  const record: RepoMcpApprovalRecord = { configHash, approvedAt: Date.now() }
  store.approvals[normalizeWorkspaceKey(workspace)] = record
  const keys = Object.keys(store.approvals)
  if (keys.length > MAX_APPROVALS) {
    for (const key of keys.slice(0, keys.length - MAX_APPROVALS)) delete store.approvals[key]
  }
  await writeRepoMcpApprovals(file, store)
  return record
}

export async function revokeRepoMcpWorkspace(file: string, workspace: string): Promise<boolean> {
  const store = await loadRepoMcpApprovals(file)
  const key = normalizeWorkspaceKey(workspace)
  if (!(key in store.approvals)) return false
  delete store.approvals[key]
  await writeRepoMcpApprovals(file, store)
  return true
}

/** Session-scoped repo server ids that were connected since the last approval change. */
const activeRepoMcpServers = new Map<string, Set<string>>()

function trackActiveRepoServer(workspaceKey: string, serverId: string): void {
  const set = activeRepoMcpServers.get(workspaceKey) || new Set<string>()
  set.add(serverId)
  activeRepoMcpServers.set(workspaceKey, set)
}

/** Disconnect active repo-discovered servers for a workspace after a revoke or stale hash. */
export function clearActiveRepoMcpServers(workspace: string): string[] {
  const key = normalizeWorkspaceKey(workspace)
  const ids = Array.from(activeRepoMcpServers.get(key) || []).sort()
  activeRepoMcpServers.delete(key)
  return ids
}

export type RepoMcpAccessPlan = {
  status: RepoMcpConfigStatus
  servers: RepoMcpServerDetail[]
  approvedServers: McpServerConfig[]
  approved: boolean
  blockedReason: string | null
}

/** Inspect the active workspace config and its stored approval for the current file hash. */
export async function planRepoMcpAccess(
  approvalFile: string,
  workspace: string | null | undefined,
  manualServers: McpServerConfig[] = [],
): Promise<RepoMcpAccessPlan> {
  const activeWorkspace = typeof workspace === 'string' && workspace.trim() ? workspace : null
  const emptyStatus: RepoMcpConfigStatus = {
    workspace: activeWorkspace, relativePath: REPO_MCP_CONFIG_RELATIVE,
    exists: false, valid: false, approved: false, stale: false, servers: [],
  }
  if (!activeWorkspace) {
    return { status: emptyStatus, servers: [], approvedServers: [], approved: false, blockedReason: null }
  }
  const workspaceKey = normalizeWorkspaceKey(activeWorkspace)
  const read = await readRepoMcpConfig(activeWorkspace)
  if (!read.exists) {
    return { status: emptyStatus, servers: [], approvedServers: [], approved: false, blockedReason: null }
  }
  if (!read.valid || !read.hash) {
    const error = read.error || `${REPO_MCP_CONFIG_RELATIVE} could not be loaded.`
    activeRepoMcpServers.delete(workspaceKey)
    const status: RepoMcpConfigStatus = { ...emptyStatus, exists: true, valid: false, error }
    return { status, servers: [], approvedServers: [], approved: false, blockedReason: `Repo MCP config is invalid: ${error}` }
  }
  const approvals = await loadRepoMcpApprovals(approvalFile)
  const record = approvals.approvals[workspaceKey]
  const approved = record?.configHash === read.hash
  const stale = Boolean(record && record.configHash !== read.hash)

  const used = new Set((manualServers || []).map((server) => server.id))
  const servers: RepoMcpServerDetail[] = read.servers.map((server) => {
    let id = `${REPO_MCP_PREFIX}${server.id}`
    let suffix = 2
    while (used.has(id)) {
      id = `${REPO_MCP_PREFIX}${suffix}.${server.id}`
      suffix++
    }
    used.add(id)
    return {
      id,
      configId: server.id,
      name: server.name,
      transport: server.transport,
      ...(server.command ? { command: server.command } : {}),
      ...(server.args && server.args.length > 0 ? { args: server.args } : {}),
      ...(server.url ? { url: server.url } : {}),
      enabled: server.enabled !== false,
      timeoutMs: server.timeoutMs || 15_000,
    }
  })
  const approvedServers: McpServerConfig[] = approved
    ? servers.flatMap((detail) => {
        if (!detail.enabled) return []
        return [{
          id: detail.id,
          name: detail.name,
          transport: detail.transport,
          ...(detail.command ? { command: detail.command } : {}),
          ...(detail.args ? { args: detail.args } : {}),
          ...(detail.url ? { url: detail.url } : {}),
          enabled: true,
          timeoutMs: detail.timeoutMs,
        }]
      })
    : []
  const status: RepoMcpConfigStatus = {
    workspace: activeWorkspace,
    relativePath: REPO_MCP_CONFIG_RELATIVE,
    exists: true,
    valid: true,
    hash: read.hash,
    approved,
    stale,
    ...(record && (approved || stale) ? { approvedAt: record.approvedAt } : {}),
    servers,
  }
  if (!approved) {
    activeRepoMcpServers.delete(workspaceKey)
    return {
      status,
      servers,
      approvedServers: [],
      approved: false,
      blockedReason: stale
        ? `${REPO_MCP_CONFIG_RELATIVE} changed after approval. Approve the new file in Settings > MCP before connecting.`
        : `${REPO_MCP_CONFIG_RELATIVE} is not approved. Review and approve this file in Settings > MCP before connecting.`,
    }
  }
  return { status, servers, approvedServers, approved: true, blockedReason: null }
}

export type RepoMcpToolResolution =
  | { settings: McpSettings; serverId: string; source: 'manual' | 'repo' }
  | { error: string }

/**
 * Main-process gate for mcp_list_tools and mcp_call_tool. Repo-discovered servers
 * are merged only when the active workspace file hash matches the stored approval.
 */
export async function resolveMcpServerForTool(input: {
  approvalFile: string
  workspace: string | null | undefined
  manual: McpSettings | undefined
  serverId: unknown
}): Promise<RepoMcpToolResolution> {
  const manual = normalizeMcpSettings(input.manual)
  const serverId = typeof input.serverId === 'string' ? input.serverId.trim() : ''
  if (!serverId) return { error: 'MCP server id is required.' }
  const activeWorkspace = typeof input.workspace === 'string' && input.workspace.trim() ? input.workspace : null
  const plan = await planRepoMcpAccess(input.approvalFile, activeWorkspace, manual.servers || [])
  const merged: McpSettings = {
    enabled: manual.enabled,
    servers: [...(manual.servers || []), ...plan.approvedServers],
  }
  if ((manual.servers || []).some((server) => server.id === serverId)) {
    return { settings: merged, serverId, source: 'manual' }
  }
  const repoServer = plan.servers.find((server) => server.id === serverId)
  if (repoServer) {
    if (!plan.approved) {
      return { error: plan.blockedReason || `${REPO_MCP_CONFIG_RELATIVE} is not approved. Approve this file in Settings > MCP before connecting.` }
    }
    if (!repoServer.enabled) return { error: `Repo MCP server "${repoServer.id}" is disabled in ${REPO_MCP_CONFIG_RELATIVE}.` }
    if (activeWorkspace) trackActiveRepoServer(normalizeWorkspaceKey(activeWorkspace), repoServer.id)
    return { settings: merged, serverId, source: 'repo' }
  }
  if (serverId.startsWith(REPO_MCP_PREFIX)) {
    return { error: plan.blockedReason || plan.status.error || `Repo MCP server "${serverId}" is not available. Check ${REPO_MCP_CONFIG_RELATIVE} in the active workspace.` }
  }
  return { error: 'The selected MCP server is not configured or enabled.' }
}
