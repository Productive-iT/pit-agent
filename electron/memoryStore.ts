import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { redactWorkspaceContext } from './workspaceRules'

export type MemoryScope = 'global' | 'workspace'
export type MemoryEntry = { id: string; scope: MemoryScope; workspace?: string; content: string; createdAt: number; updatedAt: number; vector?: number[]; vectorModelId?: string }
type MemoryFile = { version: 1; entries: MemoryEntry[] }

const file = (base: string) => path.join(base, 'memory.json')
const writeQueues = new Map<string, Promise<unknown>>()
const sensitive = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|private[_-]?key)\s*[:=]/i
export function memoryToolDisabledReason(enabled: boolean): string | null { return enabled ? null : 'Local memory is disabled. Enable it in Settings > Memory.' }

function normalizeScope(scope: unknown): MemoryScope { return scope === 'workspace' ? 'workspace' : 'global' }
function normalizeWorkspace(workspace?: string) { return workspace ? path.resolve(workspace) : undefined }
export type SemanticEmbedder = (text: string) => Promise<number[] | null> | number[] | null
let semanticEmbedder: SemanticEmbedder | null = null
let semanticEmbedderModelId: string | null = null
let semanticQueryEmbedder: SemanticEmbedder | null = null
const REEMBED_LIMIT_PER_MINUTE = 4
let reembedWindowStarted = 0
let reembedCount = 0
const pendingReembeds = new Set<Promise<void>>()
export function setSemanticEmbedder(embedder: SemanticEmbedder | null, modelId: string | null = null, queryEmbedder?: SemanticEmbedder | null): void { semanticEmbedder = embedder; semanticEmbedderModelId = modelId; semanticQueryEmbedder = queryEmbedder || embedder }
export function resetSemanticReembedRateLimitForTests(): void { reembedWindowStarted = 0; reembedCount = 0 }
export async function waitForSemanticReembedsForTests(): Promise<void> { await Promise.all([...pendingReembeds]) }
export function semanticMemoryStatus(): { available: boolean; modelId?: string } { return semanticEmbedder ? { available: true, modelId: semanticEmbedderModelId || undefined } : { available: false } }
export function cosine(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0
  const dot = a.reduce((sum, value, index) => sum + value * b[index], 0)
  const aNorm = Math.sqrt(a.reduce((sum, value) => sum + value * value, 0))
  const bNorm = Math.sqrt(b.reduce((sum, value) => sum + value * value, 0))
  return aNorm === 0 || bNorm === 0 ? 0 : dot / (aNorm * bNorm)
}
export function validateMemoryContent(value: unknown): string {
  const content = typeof value === 'string' ? value.trim() : ''
  if (!content) throw new Error('Memory content is required.')
  if (sensitive.test(content) || /-----BEGIN [^-]+-----/i.test(content) || /\b(?:Bearer|sk-|ghp_|AIza)[A-Za-z0-9._~+/=-]{6,}/i.test(content)) throw new Error('Memory cannot contain keys, tokens, passwords, or private keys.')
  const redacted = redactWorkspaceContext(content)
  if (redacted !== content) throw new Error('Memory contains sensitive content and was rejected.')
  return redacted.slice(0, 8000)
}
async function read(base: string): Promise<MemoryFile> {
  try {
    const value = JSON.parse(await fs.readFile(file(base), 'utf8')) as Partial<MemoryFile>
    return { version: 1, entries: Array.isArray(value.entries) ? value.entries.filter((item) => item && typeof item.id === 'string' && typeof item.content === 'string') : [] }
  } catch { return { version: 1, entries: [] } }
}
async function write(base: string, value: MemoryFile) {
  const previous = writeQueues.get(base) || Promise.resolve()
  const operation = previous.catch(() => {}).then(async () => {
    await fs.mkdir(base, { recursive: true }); const target = file(base); const tmp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`
    await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8'); await fs.rename(tmp, target); return value
  })
  writeQueues.set(base, operation)
  try { return await operation } finally { if (writeQueues.get(base) === operation) writeQueues.delete(base) }
}
export async function listMemories(base: string, scope?: MemoryScope, workspace?: string) {
  const root = normalizeWorkspace(workspace); const state = await read(base)
  return state.entries.filter((entry) => (!scope || entry.scope === scope) && (entry.scope !== 'workspace' || entry.workspace === root)).sort((a, b) => b.updatedAt - a.updatedAt)
}
export async function saveMemory(base: string, input: { id?: string; scope?: MemoryScope; workspace?: string; content: string; semantic?: boolean }) {
  const scope = normalizeScope(input.scope); const workspace = scope === 'workspace' ? normalizeWorkspace(input.workspace) : undefined
  if (scope === 'workspace' && !workspace) throw new Error('Workspace memory requires an open workspace.')
  const content = validateMemoryContent(input.content); const state = await read(base); const now = Date.now(); const id = input.id || crypto.randomUUID()
  const existing = state.entries.find((entry) => entry.id === id)
  const vector = input.semantic === false || !semanticEmbedder ? null : await semanticEmbedder(content)
  const entry: MemoryEntry = { id, scope, ...(workspace ? { workspace } : {}), content, createdAt: existing?.createdAt || now, updatedAt: now, ...(vector ? { vector, vectorModelId: semanticEmbedderModelId || undefined } : {}) }
  state.entries = [...state.entries.filter((item) => item.id !== id), entry].slice(-500); await write(base, state); return entry
}
export async function deleteMemory(base: string, id: string) { const state = await read(base); const before = state.entries.length; state.entries = state.entries.filter((entry) => entry.id !== id); await write(base, state); return { deleted: before !== state.entries.length } }
export async function clearMemories(base: string, scope?: MemoryScope, workspace?: string) { const keep = await listMemories(base, undefined, undefined); const target = new Set((await listMemories(base, scope, workspace)).map((entry) => entry.id)); await write(base, { version: 1, entries: keep.filter((entry) => !target.has(entry.id)).map(({ vector: _vector, vectorModelId: _vectorModelId, ...entry }) => entry) }); return { cleared: target.size } }
export async function exportMemories(base: string, scope?: MemoryScope, workspace?: string) {
  const entries = await listMemories(base, scope, workspace)
  return entries.map(({ vector: _vector, vectorModelId: _vectorModelId, ...entry }) => entry)
}
export async function searchMemories(base: string, query: string, workspace?: string, limit = 8, options: { semantic?: boolean; threshold?: number; topK?: number } = {}) {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean); const entries = await listMemories(base, undefined, workspace)
  const queryVector = options.semantic && semanticQueryEmbedder && query.trim() ? await semanticQueryEmbedder(query) : undefined
  const topK = Math.max(1, Math.min(50, Math.trunc(options.topK ?? limit)))
  // Keep caller-provided thresholds above 1 effective (no normalized cosine can pass them).
  const threshold = Math.max(0, options.threshold ?? 0.55)
  const now = Date.now()
  if (now - reembedWindowStarted >= 60_000) { reembedWindowStarted = now; reembedCount = 0 }
  const mismatched = semanticEmbedder && options.semantic ? entries.filter((entry) => !entry.vector || entry.vectorModelId !== semanticEmbedderModelId) : []
  const reembedder = semanticEmbedder
  for (const entry of mismatched.slice(0, Math.max(0, REEMBED_LIMIT_PER_MINUTE - reembedCount))) {
    reembedCount += 1
    const task = Promise.resolve(reembedder?.(entry.content)).then(async (vector) => {
      if (!vector) return
      const state = await read(base); const current = state.entries.find((item) => item.id === entry.id)
      if (!current || !semanticEmbedder || semanticEmbedderModelId === undefined) return
      current.vector = vector; current.vectorModelId = semanticEmbedderModelId || undefined; current.updatedAt = Date.now(); await write(base, state)
    }).catch(() => {}).finally(() => { pendingReembeds.delete(task) })
    pendingReembeds.add(task)
  }
  const ranked = entries.map((entry) => ({ entry, score: terms.reduce((score, term) => score + (entry.content.toLocaleLowerCase().includes(term) ? 1 : 0), 0), semanticScore: queryVector && entry.vector && entry.vectorModelId === semanticEmbedderModelId && entry.vector.length === queryVector.length ? cosine(queryVector, entry.vector) : undefined })).filter((item) => queryVector && semanticEmbedder ? ((item.semanticScore !== undefined && item.semanticScore >= threshold) || (item.semanticScore === undefined && item.score > 0)) : (!terms.length || item.score > 0)).sort((a, b) => (b.semanticScore ?? b.score) - (a.semanticScore ?? a.score) || (b.entry.scope === 'workspace' ? 1 : 0) - (a.entry.scope === 'workspace' ? 1 : 0) || b.entry.updatedAt - a.entry.updatedAt)
  let used = 0; const result: MemoryEntry[] = []
  for (const item of ranked.slice(0, topK)) { if (used + item.entry.content.length > 6000) break; result.push(item.entry); used += item.entry.content.length }
  return result
}

export function formatMemoryContext(enabled: boolean, entries: MemoryEntry[]): string {
  if (!enabled || entries.length === 0) return ''
  return entries.map((entry) => `[${entry.scope}] ${entry.content}`).join('\n').slice(0, 6000)
}
