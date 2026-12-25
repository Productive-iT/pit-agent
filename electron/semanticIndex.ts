/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Opt-in local semantic codebase index (#88).
 *
 * - Corpus comes from repoIndex's gitignore-aware walker (one walker, not two).
 * - Embeddings go through the existing local SemanticEmbeddingSlot (via localModels).
 * - Data stays under userData/semantic-index/<sha256(workspace root)>/, never in the workspace.
 * - Incremental updates reuse repoIndex's watcher events and editor save events.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isInlineCompletionExcludedPath } from '../src/lib/inlineSuggestions'
import { SEMANTIC_INDEX_DEFAULT_MAX_MB, type SemanticIndexStatus } from '../src/lib/semanticIndexSettings'
import { onRepoWatchChanges, walkRepoTextFiles } from './repoIndex'

export type { SemanticIndexStatus } from '../src/lib/semanticIndexSettings'
import { resolvesInsideWorkspace } from './toolPolicy'

export const SEMANTIC_INDEX_DIR_NAME = 'semantic-index'
export const SEMANTIC_CHUNK_LINES = 60
export const SEMANTIC_CHUNK_OVERLAP = 10
export const SEMANTIC_MAX_FILE_BYTES = 512 * 1024
export const SEMANTIC_DEBOUNCE_MS = 2_000
export const SEMANTIC_DEFAULT_K = 8
export const SEMANTIC_QA_EMBEDDER_ENV = 'VD_AGENT_QA_EMBEDDER'
export const SEMANTIC_QA_HASH_EMBEDDER = 'hash'
const MAX_INDEXED_FILES = 5000
const CHUNK_PREVIEW_CHARS = 280

export type SemanticIndexChunk = { index: number; startLine: number; endLine: number; text: string }

export type SemanticIndexEmbedder = {
  modelId: string
  dimension?: number
  embedDocument: (text: string) => Promise<number[] | null>
  embedQuery: (text: string) => Promise<number[] | null>
}

export type SemanticIndexHit = {
  path: string
  startLine: number
  endLine: number
  lines: string
  snippet: string
  score: number
}

export type SemanticIndexQueryResult = { hits: SemanticIndexHit[]; modelId?: string } | { error: string }

export type SemanticIndexOptions = {
  userDataDir: string
  maxMb?: number
  maxBytes?: number
  embedder?: SemanticIndexEmbedder
  onStatus?: (status: SemanticIndexStatus) => void
  debounceMs?: number
  yieldBetweenFiles?: boolean
  maxFiles?: number
  /** Set from app.isPackaged by the main process; gates the QA hash embedder. */
  isPackaged?: boolean
}

export type SemanticIndexManifestChunk = { startLine: number; endLine: number; preview: string }

export type SemanticIndexManifestFile = {
  mtimeMs: number
  size: number
  hash: string
  chunkCount: number
  vectorFile: string
  vectorBytes: number
  chunks: SemanticIndexManifestChunk[]
}

export type SemanticIndexManifest = {
  version: 1
  root: string
  modelId: string
  dimension: number
  createdAt: number
  updatedAt: number
  totalChunks: number
  vectorBytes: number
  capReached?: boolean
  files: Record<string, SemanticIndexManifestFile>
}

type RuntimeOptions = SemanticIndexOptions

type SemanticIndexRuntime = {
  key: string
  root: string
  userDataDir: string
  status: SemanticIndexStatus
  maxBytes: number
  generation: number
  chain: Promise<void>
  timer?: NodeJS.Timeout
  pending: Set<string>
  debounceMs: number
  yieldBetweenFiles: boolean
  watchEnabled: boolean
  isPackaged?: boolean
  embedderOverride?: SemanticIndexEmbedder
  onStatus?: (status: SemanticIndexStatus) => void
  manifestCache?: { manifest: SemanticIndexManifest; vectors: Float32Array; offsets: Map<string, number> }
}

type ScanContext = {
  runtime: SemanticIndexRuntime
  dir: string
  manifest: SemanticIndexManifest
  embedder: SemanticIndexEmbedder
  maxBytes: number
  vectorBytes: number
  dimension: number
  force: boolean
}

type FileOutcome =
  | { outcome: 'indexed'; chunks: number }
  | { outcome: 'unchanged' }
  | { outcome: 'skipped' }
  | { outcome: 'removed' }
  | { outcome: 'capped' }
  | { outcome: 'dimension' }
  | { outcome: 'error'; error: string }

const runtimes = new Map<string, SemanticIndexRuntime>()
const statusListeners = new Set<(status: SemanticIndexStatus) => void>()
let testEmbedderProvider: ((context: { root: string }) => Promise<SemanticIndexEmbedder>) | null = null
let watchHooked = false

export function onSemanticIndexStatus(listener: (status: SemanticIndexStatus) => void): () => void {
  statusListeners.add(listener)
  return () => { statusListeners.delete(listener) }
}

/** Test seam: replace the embedder resolved for index builds and queries. */
export function setSemanticIndexEmbedderProviderForTests(provider: ((context: { root: string }) => Promise<SemanticIndexEmbedder>) | null): void {
  testEmbedderProvider = provider
}

/** Test seam: drop in-memory runtimes between tests. */
export function resetSemanticIndexStateForTests(): void {
  for (const runtime of runtimes.values()) {
    if (runtime.timer) clearTimeout(runtime.timer)
    runtime.generation += 1
    runtime.pending.clear()
  }
  runtimes.clear()
  statusListeners.clear()
  testEmbedderProvider = null
}

/** Deterministic local embedder for QA and tests only; never used unless the QA env var is set. */
export function createHashEmbedder(dimension = 64): SemanticIndexEmbedder {
  const embed = async (text: string): Promise<number[]> => {
    const vector = new Array<number>(dimension).fill(0)
    const tokens = String(text || '').toLowerCase().split(/[^a-z0-9_]+/).filter((token) => token.length >= 2)
    for (const token of tokens) {
      const digest = crypto.createHash('sha256').update(token).digest()
      const slot = digest.readUInt16BE(0) % dimension
      const sign = digest[2] % 2 === 0 ? 1 : -1
      vector[slot] += sign
    }
    const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
    return norm > 0 ? vector.map((value) => value / norm) : vector
  }
  return { modelId: 'qa-hash-embedder', dimension, embedDocument: embed, embedQuery: embed }
}

/** QA hash embedder is for unpacked dev builds and tests; packaged builds always use the real model. */
export function shouldUseQaHashEmbedder(isPackaged?: boolean): boolean {
  if (isPackaged === true) return false
  if (isPackaged === false) return true
  return process.env.NODE_ENV === 'test'
}

async function resolveEmbedder(root: string, isPackaged?: boolean): Promise<SemanticIndexEmbedder> {
  if (testEmbedderProvider) return testEmbedderProvider({ root })
  if (process.env[SEMANTIC_QA_EMBEDDER_ENV] === SEMANTIC_QA_HASH_EMBEDDER && shouldUseQaHashEmbedder(isPackaged)) return createHashEmbedder()
  const { acquireSemanticEmbedding } = await import('./localModels')
  const access = await acquireSemanticEmbedding()
  return { modelId: access.modelId, embedDocument: access.embedDocument, embedQuery: access.embedQuery }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function semanticIndexRootKey(root: string): string {
  const resolved = path.resolve(root).replace(/\\/g, '/')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function semanticIndexStoreDir(userDataDir: string, root: string): string {
  const hash = crypto.createHash('sha256').update(semanticIndexRootKey(root)).digest('hex')
  return path.join(path.resolve(userDataDir), SEMANTIC_INDEX_DIR_NAME, hash)
}

const EXTRA_CERT_EXT = /\.(crt|cer|der|csr|keystore|truststore)$/i
const EXTRA_SECRET_SEGMENT = /(^|\/)(secrets?|credentials?)(\/|$)/i

/** #86 secret exclusions plus certificates and secret folders. */
export function isSemanticIndexExcluded(filePath: string): boolean {
  if (isInlineCompletionExcludedPath(filePath)) return true
  const normalized = String(filePath || '').replace(/\\/g, '/').toLowerCase()
  const base = normalized.split('/').pop() || ''
  if (EXTRA_CERT_EXT.test(base)) return true
  return EXTRA_SECRET_SEGMENT.test(normalized)
}

/** ~60-line chunks with a 10-line overlap; line numbers are 1-based and inclusive. */
export function chunkSourceText(
  text: string,
  options: { linesPerChunk?: number; overlap?: number } = {},
): SemanticIndexChunk[] {
  const linesPerChunk = Math.max(1, options.linesPerChunk ?? SEMANTIC_CHUNK_LINES)
  const overlap = Math.max(0, Math.min(linesPerChunk - 1, options.overlap ?? SEMANTIC_CHUNK_OVERLAP))
  const step = Math.max(1, linesPerChunk - overlap)
  const lines = String(text || '').split(/\r?\n/)
  const chunks: SemanticIndexChunk[] = []
  for (let start = 0; start < lines.length; start += step) {
    const end = Math.min(lines.length, start + linesPerChunk)
    const chunkText = lines.slice(start, end).join('\n')
    if (chunkText.trim()) chunks.push({ index: chunks.length, startLine: start + 1, endLine: end, text: chunkText })
    if (end >= lines.length) break
  }
  return chunks
}

function embeddingInput(relativePath: string, chunk: SemanticIndexChunk): string {
  return `File: ${relativePath}\nLines ${chunk.startLine}-${chunk.endLine}\n${chunk.text}`
}

function relativePosix(root: string, file: string): string {
  return path.relative(path.resolve(root), path.resolve(file)).replace(/\\/g, '/')
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** Accept a root-relative path or an absolute path inside root; reject anything else. */
function relativeToRoot(root: string, filePath: string): string | null {
  if (!filePath) return null
  const raw = String(filePath)
  const rel = path.isAbsolute(raw) ? path.relative(path.resolve(root), path.resolve(raw)) : raw.replace(/^\.([\\/])/, '')
  const posix = rel.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!posix || posix === '..' || posix.startsWith('../') || path.isAbsolute(posix)) return null
  return posix
}

function resolveMaxBytes(options: { maxBytes?: number; maxMb?: number }): number {
  if (typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes)) return Math.max(0, Math.floor(options.maxBytes))
  const mb = typeof options.maxMb === 'number' && Number.isFinite(options.maxMb) ? options.maxMb : SEMANTIC_INDEX_DEFAULT_MAX_MB
  return Math.max(0, Math.floor(mb * 1024 * 1024))
}

function getRuntime(root: string, options: RuntimeOptions): SemanticIndexRuntime {
  const resolvedRoot = path.resolve(root)
  const userDataDir = path.resolve(options.userDataDir)
  const key = `${userDataDir.toLowerCase()}::${semanticIndexRootKey(resolvedRoot)}`
  let runtime = runtimes.get(key)
  if (!runtime) {
    runtime = {
      key,
      root: resolvedRoot,
      userDataDir,
      status: { state: 'idle', root: resolvedRoot, files: 0, maxMb: resolveMaxBytes(options) / (1024 * 1024) },
      maxBytes: resolveMaxBytes(options),
      generation: 0,
      chain: Promise.resolve(),
      pending: new Set(),
      debounceMs: options.debounceMs ?? SEMANTIC_DEBOUNCE_MS,
      yieldBetweenFiles: options.yieldBetweenFiles !== false,
      watchEnabled: false,
    }
    runtimes.set(key, runtime)
  }
  if (options.onStatus) runtime.onStatus = options.onStatus
  if (options.embedder) runtime.embedderOverride = options.embedder
  if (options.isPackaged !== undefined) runtime.isPackaged = options.isPackaged
  if (options.debounceMs !== undefined) runtime.debounceMs = Math.max(0, options.debounceMs)
  if (options.yieldBetweenFiles !== undefined) runtime.yieldBetweenFiles = options.yieldBetweenFiles
  if (options.maxBytes !== undefined || options.maxMb !== undefined) runtime.maxBytes = resolveMaxBytes(options)
  return runtime
}

function emitStatus(runtime: SemanticIndexRuntime, patch: Partial<SemanticIndexStatus>): void {
  const status: SemanticIndexStatus = { ...runtime.status, ...patch, root: runtime.root, maxMb: runtime.maxBytes / (1024 * 1024) }
  runtime.status = status
  try { runtime.onStatus?.(status) } catch { /* status listeners must not break indexing */ }
  for (const listener of statusListeners) {
    try { listener(status) } catch { /* status listeners must not break indexing */ }
  }
}

function emitError(runtime: SemanticIndexRuntime, message: string, files = runtime.status.files): void {
  emitStatus(runtime, { state: 'error', files, error: message, message, durationMs: undefined, capReached: false })
}

async function yieldToUi(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

function enqueue(runtime: SemanticIndexRuntime, task: () => Promise<void>): Promise<void> {
  const run = runtime.chain.catch(() => {}).then(task)
  runtime.chain = run.catch(() => {})
  return run
}

function sha256Hex(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

async function loadManifest(dir: string, root: string): Promise<SemanticIndexManifest | null> {
  try {
    const raw = JSON.parse(await fs.promises.readFile(path.join(dir, 'manifest.json'), 'utf8')) as Partial<SemanticIndexManifest>
    if (!raw || raw.version !== 1 || typeof raw.files !== 'object' || raw.files === null) return null
    if (typeof raw.modelId !== 'string' || typeof raw.dimension !== 'number') return null
    if (typeof raw.root !== 'string' || semanticIndexRootKey(raw.root) !== semanticIndexRootKey(root)) return null
    const files: Record<string, SemanticIndexManifestFile> = {}
    for (const [rel, entry] of Object.entries(raw.files)) {
      if (!entry || typeof entry.vectorFile !== 'string' || !Array.isArray(entry.chunks)) continue
      const chunks: SemanticIndexManifestChunk[] = entry.chunks.map((chunk) => ({
        startLine: Number(chunk?.startLine) || 1,
        endLine: Number(chunk?.endLine) || 1,
        preview: String(chunk?.preview || ''),
      }))
      files[rel] = {
        mtimeMs: Number(entry.mtimeMs) || 0,
        size: Number(entry.size) || 0,
        hash: String(entry.hash || ''),
        chunkCount: chunks.length,
        vectorFile: entry.vectorFile,
        vectorBytes: Number(entry.vectorBytes) || 0,
        chunks,
      }
    }
    return {
      version: 1,
      root,
      modelId: raw.modelId,
      dimension: raw.dimension,
      createdAt: Number(raw.createdAt) || 0,
      updatedAt: Number(raw.updatedAt) || 0,
      totalChunks: Number(raw.totalChunks) || 0,
      vectorBytes: Number(raw.vectorBytes) || 0,
      capReached: raw.capReached === true,
      files,
    }
  } catch {
    return null
  }
}

function refreshManifestTotals(manifest: SemanticIndexManifest): void {
  let chunks = 0
  let bytes = 0
  for (const entry of Object.values(manifest.files)) {
    chunks += entry.chunks.length
    bytes += entry.vectorBytes
  }
  manifest.totalChunks = chunks
  manifest.vectorBytes = bytes
}

async function saveManifest(dir: string, manifest: SemanticIndexManifest, runtime: SemanticIndexRuntime): Promise<number> {
  refreshManifestTotals(manifest)
  manifest.updatedAt = Date.now()
  await fs.promises.mkdir(dir, { recursive: true })
  const json = JSON.stringify(manifest)
  const target = path.join(dir, 'manifest.json')
  const tmp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`
  await fs.promises.writeFile(tmp, json, 'utf8')
  await fs.promises.rename(tmp, target)
  runtime.manifestCache = undefined
  return Buffer.byteLength(json)
}

async function writeVectorFile(dir: string, vectorFile: string, values: Float32Array): Promise<void> {
  if (!/^[a-f0-9]{40}\.f32$/.test(vectorFile)) throw new Error('Invalid vector file name.')
  const vectorsDir = path.join(dir, 'vectors')
  await fs.promises.mkdir(vectorsDir, { recursive: true })
  const target = path.join(vectorsDir, vectorFile)
  const tmp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`
  const buffer = Buffer.from(values.buffer, values.byteOffset, values.byteLength)
  await fs.promises.writeFile(tmp, buffer)
  await fs.promises.rename(tmp, target)
}

async function pruneVectorFiles(dir: string, manifest: SemanticIndexManifest): Promise<void> {
  const vectorsDir = path.join(dir, 'vectors')
  const keep = new Set(Object.values(manifest.files).map((entry) => entry.vectorFile))
  const names = await fs.promises.readdir(vectorsDir).catch(() => [] as string[])
  for (const name of names) {
    if (!name.endsWith('.f32') || keep.has(name)) continue
    await fs.promises.rm(path.join(vectorsDir, name), { force: true }).catch(() => {})
  }
}

async function removeEntry(ctx: ScanContext, relPath: string): Promise<FileOutcome> {
  const previous = ctx.manifest.files[relPath]
  if (!previous) return { outcome: 'skipped' }
  delete ctx.manifest.files[relPath]
  ctx.vectorBytes = Math.max(0, ctx.vectorBytes - previous.vectorBytes)
  if (/^[a-f0-9]{40}\.f32$/.test(previous.vectorFile)) {
    await fs.promises.rm(path.join(ctx.dir, 'vectors', previous.vectorFile), { force: true }).catch(() => {})
  }
  return { outcome: 'removed' }
}

async function indexCandidate(ctx: ScanContext, relPath: string, absPath: string): Promise<FileOutcome> {
  const previous = ctx.manifest.files[relPath]
  if (isSemanticIndexExcluded(relPath)) return removeEntry(ctx, relPath)
  if (!isInsideRoot(ctx.runtime.root, absPath) || !(await resolvesInsideWorkspace(ctx.runtime.root, absPath))) {
    return removeEntry(ctx, relPath)
  }
  const stat = await fs.promises.stat(absPath).catch(() => null)
  if (!stat || !stat.isFile() || stat.size > SEMANTIC_MAX_FILE_BYTES) return removeEntry(ctx, relPath)
  const modifiedMs = Math.round(stat.mtimeMs)
  if (!ctx.force && previous && ctx.dimension > 0 && previous.size === stat.size && previous.mtimeMs === modifiedMs) {
    return { outcome: 'unchanged' }
  }
  const buffer = await fs.promises.readFile(absPath).catch(() => null)
  if (!buffer || buffer.includes(0)) return removeEntry(ctx, relPath)
  const hash = sha256Hex(buffer)
  if (!ctx.force && previous && ctx.dimension > 0 && previous.hash === hash && previous.chunks.length > 0) {
    ctx.manifest.files[relPath] = { ...previous, mtimeMs: modifiedMs, size: stat.size }
    return { outcome: 'unchanged' }
  }
  const text = buffer.toString('utf8')
  const chunks = chunkSourceText(text)
  if (chunks.length === 0) return removeEntry(ctx, relPath)

  const vectors: number[][] = []
  let dimension = ctx.dimension
  for (const chunk of chunks) {
    const vector = await ctx.embedder.embedDocument(embeddingInput(relPath, chunk))
    if (!vector || vector.length === 0) return { outcome: 'error', error: 'Embedding model returned no vector.' }
    if (dimension === 0) dimension = vector.length
    if (vector.length !== dimension) return { outcome: 'dimension' }
    vectors.push(vector)
  }
  const flat = new Float32Array(chunks.length * dimension)
  for (let chunkIndex = 0; chunkIndex < vectors.length; chunkIndex++) {
    flat.set(vectors[chunkIndex], chunkIndex * dimension)
  }
  const entry: SemanticIndexManifestFile = {
    mtimeMs: modifiedMs,
    size: stat.size,
    hash,
    chunkCount: chunks.length,
    vectorFile: `${crypto.createHash('sha1').update(relPath).digest('hex')}.f32`,
    vectorBytes: flat.byteLength,
    chunks: chunks.map((chunk) => ({ startLine: chunk.startLine, endLine: chunk.endLine, preview: chunk.text.slice(0, CHUNK_PREVIEW_CHARS) })),
  }
  const manifestDelta = JSON.stringify(entry).length - (previous ? JSON.stringify(previous).length : 0) + (previous ? 0 : relPath.length + 6)
  const nextVectorBytes = ctx.vectorBytes - (previous?.vectorBytes || 0) + entry.vectorBytes
  if (nextVectorBytes + manifestDelta > ctx.maxBytes) return { outcome: 'capped' }
  await writeVectorFile(ctx.dir, entry.vectorFile, flat)
  ctx.vectorBytes = nextVectorBytes
  ctx.dimension = dimension
  ctx.manifest.dimension = dimension
  ctx.manifest.files[relPath] = entry
  return { outcome: 'indexed', chunks: chunks.length }
}

async function loadVectorStore(dir: string, manifest: SemanticIndexManifest): Promise<{ vectors: Float32Array; offsets: Map<string, number> } | null> {
  const dimension = manifest.dimension
  if (!dimension || dimension <= 0) return null
  const entries = Object.entries(manifest.files)
  let totalChunks = 0
  for (const [, entry] of entries) totalChunks += entry.chunks.length
  const vectors = new Float32Array(totalChunks * dimension)
  const offsets = new Map<string, number>()
  let cursor = 0
  for (const [relPath, entry] of entries) {
    offsets.set(relPath, cursor)
    if (entry.chunks.length === 0) continue
    if (!/^[a-f0-9]{40}\.f32$/.test(entry.vectorFile)) return null
    const buffer = await fs.promises.readFile(path.join(dir, 'vectors', entry.vectorFile)).catch(() => null)
    if (!buffer || buffer.byteLength !== entry.chunks.length * dimension * 4) return null
    const copy = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    const floats = new Float32Array(copy)
    for (let chunkIndex = 0; chunkIndex < entry.chunks.length; chunkIndex++) {
      const base = chunkIndex * dimension
      let norm = 0
      for (let d = 0; d < dimension; d++) {
        const value = floats[base + d]
        norm += value * value
      }
      norm = Math.sqrt(norm)
      const target = (cursor + chunkIndex) * dimension
      for (let d = 0; d < dimension; d++) vectors[target + d] = norm > 0 ? floats[base + d] / norm : 0
    }
    cursor += entry.chunks.length
  }
  return { vectors, offsets }
}

async function runFullScan(runtime: SemanticIndexRuntime, force: boolean, options: RuntimeOptions): Promise<void> {
  const startedAt = Date.now()
  const generation = runtime.generation
  const root = runtime.root
  const dir = semanticIndexStoreDir(runtime.userDataDir, root)
  const maxBytes = runtime.maxBytes
  emitStatus(runtime, { state: 'indexing', files: 0, total: 0, maxMb: maxBytes / (1024 * 1024), error: undefined, message: undefined, capReached: false })
  let embedder: SemanticIndexEmbedder
  try {
    embedder = options.embedder || runtime.embedderOverride || await resolveEmbedder(root, runtime.isPackaged)
  } catch (error) {
    emitError(runtime, errorMessage(error), 0)
    return
  }
  let candidates: { file: string; size: number; modifiedMs: number; rel: string }[]
  try {
    const walked = await walkRepoTextFiles(root, {
      skipLockfiles: true,
      maxFileBytes: SEMANTIC_MAX_FILE_BYTES,
      maxFiles: options.maxFiles ?? MAX_INDEXED_FILES,
      exclude: (file, relative) => isSemanticIndexExcluded(relative || file),
    })
    candidates = walked
      .map((item) => ({ ...item, rel: relativePosix(root, item.file) }))
      .filter((item) => item.rel && !isSemanticIndexExcluded(item.rel))
  } catch (error) {
    emitError(runtime, errorMessage(error), 0)
    return
  }
  let existing = await loadManifest(dir, root)
  if (existing && (existing.modelId !== embedder.modelId || (embedder.dimension && existing.dimension !== embedder.dimension))) existing = null
  if (force) existing = null
  let manifestBytes = 0
  if (existing) {
    manifestBytes = await fs.promises.stat(path.join(dir, 'manifest.json')).then((stat) => stat.size).catch(() => 0)
  }
  const manifest: SemanticIndexManifest = existing
    ? { ...existing, root, files: { ...existing.files } }
    : { version: 1, root, modelId: embedder.modelId, dimension: embedder.dimension || 0, createdAt: Date.now(), updatedAt: Date.now(), totalChunks: 0, vectorBytes: 0, files: {} }
  refreshManifestTotals(manifest)
  const ctx: ScanContext = { runtime, dir, manifest, embedder, maxBytes, vectorBytes: manifest.vectorBytes, dimension: manifest.dimension || 0, force }
  const candidateRels = new Set(candidates.map((item) => item.rel))
  let updatedFiles = 0
  let reusedFiles = 0
  let removedFiles = 0
  let capReached = false

  for (let index = 0; index < candidates.length; index++) {
    if (runtime.generation !== generation) return
    const item = candidates[index]
    const result = await indexCandidate(ctx, item.rel, item.file)
    if (result.outcome === 'indexed') updatedFiles += 1
    else if (result.outcome === 'unchanged') reusedFiles += 1
    else if (result.outcome === 'removed') removedFiles += 1
    else if (result.outcome === 'capped') { capReached = true; break }
    else if (result.outcome === 'error') { emitError(runtime, result.error, reusedFiles + updatedFiles); return }
    else if (result.outcome === 'dimension') { emitError(runtime, 'Embedding dimension changed. Clear the index and rebuild.', reusedFiles + updatedFiles); return }
    emitStatus(runtime, {
      state: 'indexing',
      files: index + 1,
      total: candidates.length,
      chunks: manifest.totalChunks,
      bytes: ctx.vectorBytes + manifestBytes,
    })
    if (runtime.yieldBetweenFiles) await yieldToUi()
  }

  if (runtime.generation !== generation) return
  for (const rel of Object.keys(manifest.files)) {
    if (candidateRels.has(rel)) continue
    const removed = await removeEntry(ctx, rel)
    if (removed.outcome === 'removed') removedFiles += 1
  }
  if (runtime.generation !== generation) return

  const needsSave = !existing || updatedFiles > 0 || removedFiles > 0 || capReached !== (existing?.capReached === true)
  if (needsSave) {
    manifest.capReached = capReached
    try {
      manifestBytes = await saveManifest(ctx.dir, manifest, runtime)
    } catch (error) {
      emitError(runtime, errorMessage(error), Object.keys(manifest.files).length)
      return
    }
    await pruneVectorFiles(ctx.dir, manifest)
  }
  emitStatus(runtime, {
    state: capReached ? 'cap-reached' : 'ready',
    files: Object.keys(manifest.files).length,
    total: candidates.length,
    chunks: manifest.totalChunks,
    bytes: ctx.vectorBytes + manifestBytes,
    modelId: manifest.modelId,
    builtAt: manifest.updatedAt,
    durationMs: Date.now() - startedAt,
    updatedFiles,
    removedFiles,
    capReached,
    message: capReached ? 'cap reached' : undefined,
    error: undefined,
  })
}

async function runIncremental(runtime: SemanticIndexRuntime, relPaths: string[], options: RuntimeOptions): Promise<void> {
  if (relPaths.length === 0) {
    await runFullScan(runtime, false, options)
    return
  }
  const startedAt = Date.now()
  const generation = runtime.generation
  const root = runtime.root
  const dir = semanticIndexStoreDir(runtime.userDataDir, root)
  const maxBytes = runtime.maxBytes
  const maxMb = maxBytes / (1024 * 1024)
  emitStatus(runtime, { state: 'indexing', files: 0, total: relPaths.length, maxMb, error: undefined, message: undefined })
  let embedder: SemanticIndexEmbedder
  try {
    embedder = options.embedder || runtime.embedderOverride || await resolveEmbedder(root, runtime.isPackaged)
  } catch (error) {
    emitError(runtime, errorMessage(error))
    return
  }
  const existing = await loadManifest(dir, root)
  if (!existing) { await runFullScan(runtime, false, options); return }
  if (existing.modelId !== embedder.modelId || (embedder.dimension && existing.dimension !== embedder.dimension)) {
    await runFullScan(runtime, false, options)
    return
  }
  let manifestBytes = await fs.promises.stat(path.join(dir, 'manifest.json')).then((stat) => stat.size).catch(() => 0)
  const manifest: SemanticIndexManifest = { ...existing, root, files: { ...existing.files } }
  refreshManifestTotals(manifest)
  const ctx: ScanContext = { runtime, dir, manifest, embedder, maxBytes, vectorBytes: manifest.vectorBytes, dimension: manifest.dimension || 0, force: false }
  let updatedFiles = 0
  let removedFiles = 0
  let capReached = false
  const unique = [...new Set(relPaths)]

  for (let index = 0; index < unique.length; index++) {
    if (runtime.generation !== generation) return
    const rel = relativeToRoot(root, unique[index])
    if (!rel) continue
    const result = await indexCandidate(ctx, rel, path.resolve(root, rel))
    if (result.outcome === 'indexed') updatedFiles += 1
    else if (result.outcome === 'removed') removedFiles += 1
    else if (result.outcome === 'capped') { capReached = true; break }
    else if (result.outcome === 'error') { emitError(runtime, result.error); return }
    else if (result.outcome === 'dimension') { emitError(runtime, 'Embedding dimension changed. Clear the index and rebuild.'); return }
    emitStatus(runtime, {
      state: 'indexing',
      files: index + 1,
      total: unique.length,
      chunks: manifest.totalChunks,
      bytes: ctx.vectorBytes + manifestBytes,
    })
    if (runtime.yieldBetweenFiles) await yieldToUi()
  }
  if (runtime.generation !== generation) return

  const priorCap = existing.capReached === true
  if (updatedFiles === 0 && removedFiles === 0 && !capReached) {
    emitStatus(runtime, {
      state: priorCap ? 'cap-reached' : 'ready',
      files: Object.keys(manifest.files).length,
      chunks: manifest.totalChunks,
      bytes: ctx.vectorBytes + manifestBytes,
      modelId: manifest.modelId,
      builtAt: existing.updatedAt,
      durationMs: Date.now() - startedAt,
      updatedFiles: 0,
      removedFiles: 0,
      capReached: priorCap,
      message: priorCap ? 'cap reached' : undefined,
      error: undefined,
    })
    return
  }
  manifest.capReached = capReached || priorCap
  try {
    manifestBytes = await saveManifest(dir, manifest, runtime)
  } catch (error) {
    emitError(runtime, errorMessage(error), Object.keys(manifest.files).length)
    return
  }
  await pruneVectorFiles(dir, manifest)
  const cap = manifest.capReached === true
  emitStatus(runtime, {
    state: cap ? 'cap-reached' : 'ready',
    files: Object.keys(manifest.files).length,
    chunks: manifest.totalChunks,
    bytes: ctx.vectorBytes + manifestBytes,
    modelId: manifest.modelId,
    builtAt: manifest.updatedAt,
    durationMs: Date.now() - startedAt,
    updatedFiles,
    removedFiles,
    capReached: cap,
    message: cap ? 'cap reached' : undefined,
    error: undefined,
  })
}

function ensureWatchHook(): void {
  if (watchHooked) return
  watchHooked = true
  onRepoWatchChanges((root, files) => {
    const rootKey = semanticIndexRootKey(root)
    for (const runtime of runtimes.values()) {
      if (semanticIndexRootKey(runtime.root) !== rootKey) continue
      if (!runtime.watchEnabled || runtime.status.state === 'off' || runtime.status.state === 'error') continue
      const options: RuntimeOptions = { userDataDir: runtime.userDataDir, maxBytes: runtime.maxBytes }
      if (files.length === 0) { queueSemanticIndexUpdate(runtime.root, null, options); continue }
      const rels = files.map((file) => relativeToRoot(runtime.root, file)).filter((rel): rel is string => rel !== null && rel !== '')
      if (rels.length > 0) queueSemanticIndexUpdate(runtime.root, rels, options)
    }
  })
}

export function setSemanticIndexWatchEnabled(root: string, enabled: boolean, options: RuntimeOptions): void {
  const runtime = getRuntime(root, options)
  runtime.watchEnabled = enabled
  if (enabled) ensureWatchHook()
}

/** Queue a debounced incremental update (2 s) for changed paths; null or empty means full rescan. */
export function queueSemanticIndexUpdate(root: string, changedPaths: string[] | null, options: RuntimeOptions = { userDataDir: '' }): void {
  if (!options.userDataDir) return
  const runtime = getRuntime(root, options)
  ensureWatchHook()
  if (changedPaths === null || changedPaths.length === 0) {
    runtime.pending.add('')
  } else {
    let added = false
    for (const changed of changedPaths) {
      const rel = relativeToRoot(runtime.root, changed)
      if (!rel || isSemanticIndexExcluded(rel)) continue
      runtime.pending.add(rel)
      added = true
    }
    if (!added && !runtime.pending.has('')) return
  }
  if (runtime.timer) clearTimeout(runtime.timer)
  runtime.timer = setTimeout(() => {
    runtime.timer = undefined
    const pending = [...runtime.pending]
    runtime.pending.clear()
    const flushOptions: RuntimeOptions = { userDataDir: runtime.userDataDir, maxBytes: runtime.maxBytes, onStatus: runtime.onStatus, embedder: runtime.embedderOverride, debounceMs: runtime.debounceMs, yieldBetweenFiles: runtime.yieldBetweenFiles }
    void enqueue(runtime, () => (pending.includes('') ? runFullScan(runtime, false, flushOptions) : runIncremental(runtime, pending, flushOptions))).catch(() => {})
  }, runtime.debounceMs)
  runtime.timer.unref?.()
}

/** Notify the index about editor saves or file operations in the active workspace. */
export function notifySemanticIndexFilesChanged(filePaths: string[]): void {
  if (filePaths.length === 0) return
  for (const runtime of runtimes.values()) {
    if (!runtime.watchEnabled || runtime.status.state === 'off' || runtime.status.state === 'error') continue
    const changed: string[] = []
    for (const filePath of filePaths) {
      const rel = relativeToRoot(runtime.root, filePath)
      if (rel && !isSemanticIndexExcluded(rel)) changed.push(rel)
    }
    if (changed.length > 0) queueSemanticIndexUpdate(runtime.root, changed, { userDataDir: runtime.userDataDir, maxBytes: runtime.maxBytes })
  }
}

export async function readSemanticIndexStatus(root: string, options: RuntimeOptions): Promise<SemanticIndexStatus> {
  const runtime = getRuntime(root, options)
  if (runtime.timer || runtime.pending.size > 0) return { ...runtime.status, maxMb: runtime.maxBytes / (1024 * 1024) }
  if (runtime.status.state === 'indexing' || runtime.status.state === 'ready' || runtime.status.state === 'cap-reached' || runtime.status.state === 'error') {
    return { ...runtime.status, maxMb: runtime.maxBytes / (1024 * 1024) }
  }
  const dir = semanticIndexStoreDir(runtime.userDataDir, runtime.root)
  const manifest = await loadManifest(dir, runtime.root)
  if (!manifest) {
    const status: SemanticIndexStatus = { state: 'idle', root: runtime.root, files: 0, chunks: 0, bytes: 0, maxMb: runtime.maxBytes / (1024 * 1024) }
    runtime.status = status
    return status
  }
  const manifestBytes = await fs.promises.stat(path.join(dir, 'manifest.json')).then((stat) => stat.size).catch(() => 0)
  const cap = manifest.capReached === true
  const status: SemanticIndexStatus = {
    state: cap ? 'cap-reached' : 'ready',
    root: runtime.root,
    files: Object.keys(manifest.files).length,
    chunks: manifest.totalChunks,
    bytes: manifest.vectorBytes + manifestBytes,
    maxMb: runtime.maxBytes / (1024 * 1024),
    modelId: manifest.modelId,
    builtAt: manifest.updatedAt,
    capReached: cap,
    message: cap ? 'cap reached' : undefined,
  }
  runtime.status = status
  return status
}

/** Scan corpus and manifest; re-embed only changed files. force=true re-embeds everything. */
export async function rebuildSemanticIndex(root: string, options: RuntimeOptions & { force?: boolean }): Promise<SemanticIndexStatus> {
  const runtime = getRuntime(root, options)
  await enqueue(runtime, () => runFullScan(runtime, options.force === true, options))
  return { ...runtime.status }
}

/** Ensure the index exists for the workspace (builds when missing, idle, or after error). */
export async function ensureSemanticIndex(root: string, options: RuntimeOptions & { force?: boolean }): Promise<SemanticIndexStatus> {
  const runtime = getRuntime(root, options)
  if (runtime.status.state === 'indexing') {
    await runtime.chain.catch(() => {})
    return { ...runtime.status }
  }
  const current = await readSemanticIndexStatus(root, options)
  if (!options.force && (current.state === 'ready' || current.state === 'cap-reached' || current.state === 'error')) return current
  return rebuildSemanticIndex(root, { ...options, force: options.force === true })
}

/** Stop timers and an in-flight build for this root without deleting stored data. */
export function disableSemanticIndex(root: string, options: RuntimeOptions): SemanticIndexStatus {
  const runtime = getRuntime(root, options)
  if (runtime.timer) { clearTimeout(runtime.timer); runtime.timer = undefined }
  runtime.pending.clear()
  runtime.watchEnabled = false
  runtime.generation += 1
  emitStatus(runtime, { state: 'off', files: runtime.status.files || 0, error: undefined, message: undefined, capReached: false, durationMs: undefined })
  return { ...runtime.status }
}

export async function clearSemanticIndex(root: string, options: RuntimeOptions): Promise<SemanticIndexStatus> {
  const runtime = getRuntime(root, options)
  runtime.generation += 1
  if (runtime.timer) { clearTimeout(runtime.timer); runtime.timer = undefined }
  runtime.pending.clear()
  const dir = semanticIndexStoreDir(runtime.userDataDir, runtime.root)
  await enqueue(runtime, async () => {
    runtime.manifestCache = undefined
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
  })
  const status: SemanticIndexStatus = { state: 'idle', root: runtime.root, files: 0, chunks: 0, bytes: 0, maxMb: runtime.maxBytes / (1024 * 1024), message: 'Index cleared.' }
  emitStatus(runtime, status)
  return { ...status }
}

export async function updateSemanticIndexFiles(root: string, changedPaths: string[], options: RuntimeOptions): Promise<SemanticIndexStatus> {
  const runtime = getRuntime(root, options)
  const rels: string[] = []
  for (const changed of changedPaths) {
    const rel = relativeToRoot(runtime.root, changed)
    if (rel) rels.push(rel)
  }
  if (changedPaths.length > 0 && rels.length === 0) return { ...runtime.status }
  await enqueue(runtime, () => runIncremental(runtime, rels, options))
  return { ...runtime.status }
}

export async function querySemanticIndex(root: string, text: string, k = SEMANTIC_DEFAULT_K, options: RuntimeOptions = { userDataDir: '' }): Promise<SemanticIndexQueryResult> {
  const query = String(text || '').trim()
  if (!query) return { error: 'Semantic index query requires text.' }
  if (!options.userDataDir) return { error: 'Semantic index storage is not configured.' }
  const runtime = getRuntime(root, options)
  if (runtime.status.state === 'indexing') await runtime.chain.catch(() => {})
  const dir = semanticIndexStoreDir(runtime.userDataDir, runtime.root)
  let cached = runtime.manifestCache
  if (!cached) {
    const manifest = await loadManifest(dir, runtime.root)
    if (!manifest || Object.keys(manifest.files).length === 0) return { error: 'Semantic index is not built yet. Rebuild the index first.' }
    const store = await loadVectorStore(dir, manifest)
    if (!store) return { error: 'Semantic index data is incomplete. Rebuild the index.' }
    cached = { manifest, vectors: store.vectors, offsets: store.offsets }
    runtime.manifestCache = cached
  }
  let embedder: SemanticIndexEmbedder
  try {
    embedder = options.embedder || runtime.embedderOverride || await resolveEmbedder(runtime.root, runtime.isPackaged)
  } catch (error) {
    return { error: errorMessage(error) }
  }
  if (embedder.modelId !== cached.manifest.modelId) return { error: 'Embedding model changed. Rebuild the index.' }
  const dimension = cached.manifest.dimension
  if (!dimension || dimension <= 0) return { error: 'Semantic index data is incomplete. Rebuild the index.' }
  let queryVector: number[] | null
  try {
    queryVector = await embedder.embedQuery(query)
  } catch (error) {
    return { error: errorMessage(error) }
  }
  if (!queryVector || queryVector.length !== dimension) return { error: 'Embedding model returned a different vector size. Rebuild the index.' }
  let norm = 0
  for (const value of queryVector) norm += value * value
  norm = Math.sqrt(norm)
  if (norm === 0) return { error: 'Embedding model returned an empty query vector.' }

  const hits: SemanticIndexHit[] = []
  for (const [relPath, entry] of Object.entries(cached.manifest.files)) {
    const fileOffset = cached.offsets.get(relPath) ?? 0
    for (let chunkIndex = 0; chunkIndex < entry.chunks.length; chunkIndex++) {
      const base = (fileOffset + chunkIndex) * dimension
      let dot = 0
      for (let d = 0; d < dimension; d++) dot += cached.vectors[base + d] * queryVector[d]
      const score = dot / norm
      if (score <= 0) continue
      const chunk = entry.chunks[chunkIndex]
      hits.push({
        path: relPath,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        lines: `${chunk.startLine}-${chunk.endLine}`,
        snippet: chunk.preview,
        score: Math.round(score * 10000) / 10000,
      })
    }
  }
  const limit = Math.max(1, Math.min(50, Math.trunc(Number(k) || SEMANTIC_DEFAULT_K)))
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.startLine - b.startLine)
  return { hits: hits.slice(0, limit), modelId: cached.manifest.modelId }
}
