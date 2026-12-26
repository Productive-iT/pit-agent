/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * On-disk chat history: one JSON file per session in `<userData>/conversations/<id>.json`.
 * Pure Node (no Electron imports) so it can be unit tested against a temp directory.
 */
import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import { sanitizeAgentActivityRun, type AgentActivityRun } from '../src/lib/agentActivity'
import type { ComparedReply } from '../src/types'

export const CONVERSATION_VERSION = 2
export const MAX_STORED_MESSAGES = 1000
export const MAX_STORED_BRANCHES = 20
export const MAX_STORED_MESSAGE_CHARS = 64_000
export const MAX_STORED_CONVERSATION_BYTES = 512 * 1024
export const DEFAULT_LIST_LIMIT = 100
/** Reserved metadata file name inside the conversations folder; never a session id. */
export const STORE_FILE_BASE = 'store'
export const FOLDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/

export function isValidFolderId(id: unknown): id is string {
  return typeof id === 'string' && FOLDER_ID_PATTERN.test(id)
}

export type StoredRole = 'user' | 'assistant' | 'system'

export interface StoredMessage {
  id: string
  role: StoredRole
  content: string
  timestamp: number
  activity?: AgentActivityRun
  /** Losing side-by-side model replies kept with the picked winner (#91). */
  compared?: ComparedReply[]
}

export interface StoredBranch {
  id: string
  label: string
  parentBranchId?: string
  forkedFromMessageId?: string
  createdAt: number
  messages: StoredMessage[]
}

export interface StoredConversation {
  version: number
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: StoredMessage[]
  branches?: StoredBranch[]
  activeBranchId?: string
  earlierMessages?: StoredMessage[]
  pinnedSummary?: string
  parentSessionId?: string
  forkedFromMessageId?: string
  pinned?: boolean
  /** Time the chat was pinned; used for stable pinned ordering (#90). */
  pinnedAt?: number
  /** Folder that holds this chat, or null for "No folder" (#90). */
  folderId?: string | null
  /** Persona chosen for this chat; empty follows the workspace or global default. */
  personaId?: string
  summary?: string
  resume?: Record<string, unknown>
}

const SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/
const ROLES = new Set<StoredRole>(['user', 'assistant', 'system'])
const writeQueues = new Map<string, Promise<unknown>>()

function enqueueWrite<T>(target: string, operation: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(target) || Promise.resolve()
  const current = previous.catch(() => undefined).then(operation)
  writeQueues.set(target, current)
  return current.finally(() => {
    if (writeQueues.get(target) === current) writeQueues.delete(target)
  })
}

const KEY_PATTERNS = [
  /\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{20,}/g,
  /\bgsk_[A-Za-z0-9]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bhf_[A-Za-z0-9]{20,}/g,
  /\bxai-[A-Za-z0-9]{20,}/g,
  /\bcsk-[A-Za-z0-9]{20,}/g,
  /\bghp_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
]

export function isValidSessionId(id: unknown): id is string {
  // store.json (and its backups) live in the same folder as <id>.json chats; the
  // file name is reserved on case-insensitive file systems, so no session id may
  // match it in any letter case. The pattern already rejects dots.
  return typeof id === 'string' && SESSION_ID.test(id) && id.toLowerCase() !== STORE_FILE_BASE
}

/** Strip configured API keys and common key formats from text before it is written to disk. */
export function redactSecrets(text: string, secrets: string[] = []): string {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.length >= 12) out = out.split(secret).join('[redacted-key]')
  }
  for (const re of KEY_PATTERNS) out = out.replace(re, '[redacted-key]')
  return out
}

function toTimestamp(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function deriveTitle(messages: StoredMessage[]): string {
  const first = messages.find((m) => m.role === 'user')?.content.trim() || ''
  const line = first.split('\n')[0].trim()
  return line ? line.slice(0, 80) : 'Untitled chat'
}

function normalizeCompared(value: unknown): ComparedReply[] | undefined {
  if (!Array.isArray(value)) return undefined
  const replies = value.flatMap((item: any) => {
    if (!item || typeof item !== 'object') return []
    if (typeof item.providerId !== 'string' || !item.providerId || typeof item.model !== 'string' || !item.model) return []
    const status: ComparedReply['status'] = item.status === 'error' || item.status === 'cancelled' ? item.status : 'done'
    const finite = (input: unknown) => typeof input === 'number' && Number.isFinite(input)
    return [{
      providerId: item.providerId.slice(0, 80),
      model: item.model.slice(0, 200),
      content: typeof item.content === 'string' ? item.content.slice(0, 32_000) : '',
      status,
      ...(typeof item.error === 'string' && item.error ? { error: item.error.slice(0, 300) } : {}),
      ...(finite(item.firstTokenMs) ? { firstTokenMs: item.firstTokenMs as number } : {}),
      ...(finite(item.totalMs) ? { totalMs: item.totalMs as number } : {}),
      ...(finite(item.inputTokens) ? { inputTokens: item.inputTokens as number } : {}),
      ...(finite(item.outputTokens) ? { outputTokens: item.outputTokens as number } : {}),
      ...(finite(item.cost) ? { cost: item.cost as number } : {}),
      ...(item.winner === true ? { winner: true } : {}),
    } as ComparedReply]
  }).slice(0, 3)
  return replies.length > 0 ? replies : undefined
}

function redactCompared(replies: ComparedReply[] | undefined, secrets: string[]): ComparedReply[] | undefined {
  if (!replies) return undefined
  return replies.map((reply) => ({
    ...reply,
    content: redactSecrets(reply.content, secrets),
    ...(reply.error ? { error: redactSecrets(reply.error, secrets) } : {}),
  }))
}

function normalizeMessages(value: unknown, id: string, fallbackTime: number, secrets: string[] = []): StoredMessage[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((m: any, i) => {
    if (!m || typeof m !== 'object' || typeof m.content !== 'string' || !ROLES.has(m.role)) return []
    const activity = sanitizeAgentActivityRun(m.activity, secrets)
    const compared = normalizeCompared(m.compared)
    return [{
      id: typeof m.id === 'string' && m.id ? m.id : `${id}-${i}`,
      role: m.role,
      content: m.content.slice(0, MAX_STORED_MESSAGE_CHARS),
      timestamp: toTimestamp(m.timestamp, fallbackTime),
      ...(activity ? { activity } : {}),
      ...(compared ? { compared } : {}),
    }]
  }).slice(-MAX_STORED_MESSAGES)
}

function normalizeBranches(value: unknown, id: string, fallbackTime: number, secrets: string[] = []): StoredBranch[] | undefined {
  if (!Array.isArray(value)) return undefined
  const branches = value.flatMap((b: any, i) => {
    if (!b || typeof b !== 'object') return []
    const branchId = typeof b.id === 'string' && SESSION_ID.test(b.id) ? b.id : `branch-${i}`
    const messages = normalizeMessages(b.messages, `${id}-${branchId}`, fallbackTime, secrets)
    if (messages.length === 0) return []
    return [{
      id: branchId,
      label: typeof b.label === 'string' && b.label.trim() ? b.label.trim().slice(0, 80) : `Branch ${i + 1}`,
      parentBranchId: typeof b.parentBranchId === 'string' && SESSION_ID.test(b.parentBranchId) ? b.parentBranchId : undefined,
      forkedFromMessageId: typeof b.forkedFromMessageId === 'string' ? b.forkedFromMessageId.slice(0, 120) : undefined,
      createdAt: toTimestamp(b.createdAt, fallbackTime),
      messages: messages.slice(-MAX_STORED_MESSAGES),
    }]
  }).slice(-MAX_STORED_BRANCHES)
  return branches.length > 0 ? branches : undefined
}

/**
 * Accepts the current format and the legacy `{ messages, taskId }` files.
 * Returns null when there is nothing usable to show.
 */
export function normalizeConversation(raw: unknown, id: string, fallbackTime: number, secrets: string[] = []): StoredConversation | null {
  if (!raw || typeof raw !== 'object' || !isValidSessionId(id)) return null
  const data = raw as Record<string, unknown>
  if (!Array.isArray(data.messages)) return null

  const messages = normalizeMessages(data.messages, id, fallbackTime, secrets)
  if (messages.length === 0) return null

  const firstTs = messages[0].timestamp
  const lastTs = messages[messages.length - 1].timestamp
  const createdAt = toTimestamp(data.createdAt, firstTs)
  const updatedAt = Math.max(toTimestamp(data.updatedAt, lastTs), createdAt)
  const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim().slice(0, 80) : deriveTitle(messages)
  const branches = normalizeBranches(data.branches, id, fallbackTime, secrets)
  const activeBranchId = branches && typeof data.activeBranchId === 'string' && branches.some((branch) => branch.id === data.activeBranchId)
    ? data.activeBranchId
    : branches?.[0]?.id

  const pinned = data.pinned === true
  return {
    version: CONVERSATION_VERSION,
    id,
    title,
    createdAt,
    updatedAt,
    messages: messages.slice(-MAX_STORED_MESSAGES),
    branches,
    activeBranchId,
    earlierMessages: normalizeMessages(data.earlierMessages, `${id}-earlier`, fallbackTime, secrets),
    pinnedSummary: typeof data.pinnedSummary === 'string' ? data.pinnedSummary.slice(0, 12_000) : undefined,
    parentSessionId: isValidSessionId(data.parentSessionId) ? data.parentSessionId : undefined,
    forkedFromMessageId: typeof data.forkedFromMessageId === 'string' ? data.forkedFromMessageId.slice(0, 120) : undefined,
    pinned,
    pinnedAt: pinned ? toTimestamp(data.pinnedAt, updatedAt) : undefined,
    folderId: isValidFolderId(data.folderId) ? data.folderId : null,
    personaId: typeof data.personaId === 'string' && data.personaId.trim() ? data.personaId.trim().slice(0, 80) : undefined,
    summary: typeof data.summary === 'string' ? data.summary.slice(0, 12_000) : undefined,
    resume: data.resume && typeof data.resume === 'object' && !Array.isArray(data.resume)
      ? data.resume as Record<string, unknown>
      : undefined,
  }
}

function fileFor(dir: string, id: string) {
  return path.join(dir, `${id}.json`)
}

export async function saveConversation(
  dir: string,
  input: {
    id: string
    title?: string
    createdAt?: number
    messages: unknown[]
    branches?: unknown[]
    activeBranchId?: string
    earlierMessages?: unknown[]
    pinnedSummary?: string
    parentSessionId?: string
    forkedFromMessageId?: string
    pinned?: boolean
    pinnedAt?: number
    folderId?: string | null
    personaId?: string
    summary?: string
    resume?: Record<string, unknown>
  },
  secrets: string[] = []
): Promise<StoredConversation> {
  if (!isValidSessionId(input?.id)) throw new Error('Invalid session id')
  const now = Date.now()
  const normalized = normalizeConversation(
    { ...input, updatedAt: now, createdAt: input.createdAt ?? now },
    input.id,
    now,
    secrets,
  )
  if (!normalized) throw new Error('Conversation has no messages to save')

  const record: StoredConversation = {
    ...normalized,
    title: redactSecrets(normalized.title, secrets),
    messages: normalized.messages.map((m) => ({ ...m, content: redactSecrets(m.content, secrets), ...(m.compared ? { compared: redactCompared(m.compared, secrets) } : {}) })),
    branches: normalized.branches?.map((branch) => ({
      ...branch,
      messages: branch.messages.map((m) => ({ ...m, content: redactSecrets(m.content, secrets), ...(m.compared ? { compared: redactCompared(m.compared, secrets) } : {}) })),
    })),
    activeBranchId: normalized.activeBranchId,
    earlierMessages: normalized.earlierMessages?.map((m) => ({ ...m, content: redactSecrets(m.content, secrets), ...(m.compared ? { compared: redactCompared(m.compared, secrets) } : {}) })),
    pinnedSummary: input.pinnedSummary ? redactSecrets(input.pinnedSummary.slice(0, 12_000), secrets) : undefined,
    parentSessionId: input.parentSessionId,
    forkedFromMessageId: input.forkedFromMessageId,
    pinned: input.pinned === true,
    pinnedAt: input.pinned === true ? (normalized.pinnedAt ?? now) : undefined,
    folderId: isValidFolderId(input.folderId) ? input.folderId : null,
    summary: input.summary ? redactSecrets(input.summary.slice(0, 12_000), secrets) : undefined,
    resume: sanitizeResume(input.resume, secrets),
  }

  const boundedRecord = boundConversation(record)
  await fs.promises.mkdir(dir, { recursive: true })
  const target = fileFor(dir, record.id)
  return enqueueWrite(target, async () => {
    const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`
    const backup = `${target}.bak`
    const json = JSON.stringify(boundedRecord, null, 2)
    await fs.promises.writeFile(tmp, json, 'utf-8')
    try {
      try {
        await fs.promises.rm(backup, { force: true })
        await fs.promises.rename(target, backup)
      } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err
      }
      await fs.promises.rename(tmp, target)
    } catch (err) {
      try { await fs.promises.rename(backup, target) } catch { /* ignore */ }
      await fs.promises.rm(tmp, { force: true })
      throw err
    }
    return boundedRecord
  })
}

function sanitizeResume(value: unknown, secrets: string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  try {
    // Reject cyclic/non-serializable resume data rather than silently persisting
    // an incomplete placeholder.
    JSON.stringify(value)
    const input = value as Record<string, unknown>
    const allowed = [
      'workspacePath', 'selectedFile', 'openFiles', 'tasks', 'terminalTabs', 'terminalEntries',
      'toolExecutions', 'providerId', 'model', 'projectMemory', 'conversationSummary',
      'checkpoint', 'lastVerification', 'git', 'checklistState',
      'pinnedSummary', 'parentSessionId', 'forkedFromMessageId',
      'usage',
    ]
    const safe = Object.fromEntries(allowed.filter((key) => key in input).map((key) => [key, stripSensitiveResumeFields(input[key])]))
    const json = JSON.stringify(safe)
    if (json.length > 300_000) return { recoveryNote: 'Resume state exceeded the local storage limit.' }
    return JSON.parse(redactSecrets(json, secrets))
  } catch {
    return undefined
  }
}

function stripSensitiveResumeFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSensitiveResumeFields)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !/^(?:api[_-]?key|providers?|launch(?:command|args)?|command)$/i.test(key))
    .map(([key, child]) => [key, stripSensitiveResumeFields(child)]))
}

function boundConversation(record: StoredConversation): StoredConversation {
  let messages = record.messages
  let branches = record.branches
  const fits = (candidate: StoredMessage[], candidateBranches: StoredBranch[] | undefined = branches) =>
    Buffer.byteLength(JSON.stringify({ ...record, messages: candidate, branches: candidateBranches }, null, 2), 'utf8') <= MAX_STORED_CONVERSATION_BYTES
  while (messages.length > 1 && !fits(messages)) messages = messages.slice(1)
  if (!fits(messages)) {
    messages = messages.map((message) => ({ ...message, content: message.content.slice(0, 4_000) }))
    while (messages.length > 1 && !fits(messages)) messages = messages.slice(1)
  }
  if (branches && branches.length > 0 && !fits(messages, branches)) {
    branches = branches.map((branch) => ({
      ...branch,
      messages: branch.messages.map((message) => ({ ...message, content: message.content.slice(0, 4_000) })),
    }))
    while (branches.length > 1 && !fits(messages, branches)) {
      const dropIndex = branches.findIndex((branch) => branch.id !== record.activeBranchId)
      branches = branches.filter((_, index) => index !== (dropIndex >= 0 ? dropIndex : 0))
    }
  }
  return { ...record, messages, ...(branches ? { branches } : {}) }
}

export async function listConversations(dir: string, limit = DEFAULT_LIST_LIMIT): Promise<StoredConversation[]> {
  let names: string[]
  try {
    names = await fs.promises.readdir(dir)
  } catch {
    return []
  }

  const results: StoredConversation[] = []
  const ids = new Set(names.flatMap((name) => (
    name.endsWith('.json') ? [name.slice(0, -'.json'.length)]
      : name.endsWith('.json.bak') ? [name.slice(0, -'.json.bak'.length)]
        : []
  )))
  for (const id of ids) {
    if (!isValidSessionId(id) || id === STORE_FILE_BASE) continue
    const name = `${id}.json`
    const file = path.join(dir, name)
    try {
      const [text, stat] = await Promise.all([fs.promises.readFile(file, 'utf-8'), fs.promises.stat(file)])
      const legacyTime = /^\d{12,}$/.test(id) ? Number(id) : stat.mtimeMs
      const conv = normalizeConversation(JSON.parse(text), id, legacyTime)
      if (conv) results.push(conv)
      else console.error(`Skipping malformed conversation file: ${name}`)
    } catch {
      try {
        const backup = JSON.parse(await fs.promises.readFile(`${file}.bak`, 'utf-8'))
        const conv = normalizeConversation(backup, id, Date.now())
        if (conv) results.push(conv)
        else console.error(`Skipping malformed conversation file: ${name}`)
      } catch {
        console.error(`Skipping unreadable conversation file: ${name}`)
      }
    }
  }

  return results.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit)
}

export async function readConversation(dir: string, id: string): Promise<StoredConversation | null> {
  if (!isValidSessionId(id)) throw new Error('Invalid session id')
  const file = fileFor(dir, id)
  try {
    const [text, stat] = await Promise.all([fs.promises.readFile(file, 'utf-8'), fs.promises.stat(file)])
    return normalizeConversation(JSON.parse(text), id, stat.mtimeMs)
  } catch {
    try {
      return normalizeConversation(JSON.parse(await fs.promises.readFile(`${file}.bak`, 'utf-8')), id, Date.now())
    } catch {
      return null
    }
  }
}

export async function deleteConversation(dir: string, id: string): Promise<boolean> {
  if (!isValidSessionId(id)) throw new Error('Invalid session id')
  const target = fileFor(dir, id)
  let deleted = false
  try {
    await fs.promises.unlink(target)
    deleted = true
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err
  }
  try {
    await fs.promises.unlink(`${target}.bak`)
    deleted = true
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err
  }
  return deleted
}
