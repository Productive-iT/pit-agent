/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Main-process resolver for chat @-mentions (#89).
 * Every path is resolved against the active workspace through the #75 guard.
 * Local mentions never use the network.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  MAX_MENTIONS_PER_MESSAGE,
  estimateMentionTokens,
  mentionId,
  type ContextMentionRequest,
  type ResolvedContextMention,
  type ResolveContextMentionsResponse,
} from '../src/lib/contextMentions'
import { isSemanticIndexExcluded } from './semanticIndex'
import { isPathInsideWorkspace, resolvesInsideWorkspace } from './toolPolicy'

export const MENTION_MAX_FILE_CHARS = 48000
export const MENTION_MAX_FOLDER_ENTRIES = 80
export const MENTION_MAX_FOLDER_DEPTH = 2
export const MENTION_MAX_SYMBOL_LINES = 50
export const MENTION_MAX_DIFF_CHARS = 24000
export const MENTION_MAX_FILE_BYTES = 512 * 1024
export const MENTION_TRIM_MIN_CHARS = 400
export const MENTION_TRIM_SUFFIX = '\n[... trimmed to fit mention budget]'
export const MENTION_CODEBASE_TOP_K = 8
const FOLDER_SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'dist-electron', 'build', 'release', 'coverage', '.vite', '.next', 'out', 'target'])
const LOCK_FILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock', 'cargo.lock', 'poetry.lock', 'composer.lock', 'gemfile.lock', 'pipfile.lock', 'go.sum', 'flake.lock'])

export type MentionCodebaseHit = { path: string; startLine: number; endLine: number; snippet: string; score: number }

export type MentionResolveInput = {
  workspace: string
  mentions: ContextMentionRequest[]
  query?: string
  budgetTokens: number
  maxMb?: number
  codebase?: (query: string, k: number) => Promise<{ hits: MentionCodebaseHit[] } | { error: string }>
  readGitDiff?: (scope: 'working' | 'staged' | 'file', filePath?: string) => Promise<string | { error: string }>
  readDirectory?: (dirPath: string) => Promise<Array<{ name: string; isDirectory: boolean; size?: number }>>
}

type ResolvedBlock = ResolvedContextMention & { fullContent: string }

type ResolveOutcome = { ok: true; block: Omit<ResolvedContextMention, 'request' | 'id'> & { request: ContextMentionRequest } } | { ok: false; error: string }

function posixRelative(workspace: string, target: string): string {
  return path.relative(path.resolve(workspace), path.resolve(target)).replace(/\\/g, '/')
}

export function isExcludedMentionPath(workspace: string, absolutePath: string): boolean {
  const relative = posixRelative(workspace, absolutePath)
  if (!relative || relative.startsWith('..')) return true
  const segments = relative.split('/')
  if (segments.some((segment) => segment.startsWith('.'))) return true
  return isSemanticIndexExcluded(relative)
}

async function resolveInsideWorkspace(workspace: string, inputPath: string | undefined): Promise<{ ok: true; absolute: string; relative: string } | { ok: false; error: string }> {
  const raw = String(inputPath || '').trim()
  if (!raw) return { ok: false, error: 'Blocked mention: a workspace path is required.' }
  const absolute = path.resolve(workspace, raw)
  if (!isPathInsideWorkspace(workspace, absolute) || !(await resolvesInsideWorkspace(workspace, absolute))) {
    return { ok: false, error: 'Blocked mention: the path is outside the open workspace.' }
  }
  const relative = posixRelative(workspace, absolute)
  if (!relative || relative.startsWith('..')) return { ok: false, error: 'Blocked mention: the path is outside the open workspace.' }
  if (isExcludedMentionPath(workspace, absolute)) return { ok: false, error: 'Blocked mention: excluded files (.env, keys, certificates, SSH/cloud credentials, secret files) cannot be attached.' }
  return { ok: true, absolute, relative }
}

function languageFor(filePath: string): string {
  const ext = path.extname(filePath).slice(1).toLowerCase()
  return ext || 'text'
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const slice = text.slice(0, maxChars)
  const lastNewline = slice.lastIndexOf('\n')
  return lastNewline > maxChars * 0.6 ? slice.slice(0, lastNewline) : slice
}

async function resolveFileBlock(workspace: string, request: ContextMentionRequest): Promise<ResolveOutcome> {
  const target = await resolveInsideWorkspace(workspace, request.path)
  if (!target.ok) return target
  const stat = await fs.promises.stat(target.absolute).catch(() => null)
  if (!stat || !stat.isFile()) return { ok: false, error: 'Blocked mention: the file does not exist.' }
  if (stat.size > MENTION_MAX_FILE_BYTES) return { ok: false, error: 'Blocked mention: files larger than 512 KB cannot be attached.' }
  const buffer = await fs.promises.readFile(target.absolute).catch(() => null)
  if (!buffer || buffer.includes(0)) return { ok: false, error: 'Blocked mention: binary files cannot be attached.' }
  const text = truncateText(buffer.toString('utf8'), MENTION_MAX_FILE_CHARS)
  const kind = request.kind
  const label = kind === 'file' ? 'file' : kind === 'folder' ? 'folder' : kind === 'rules' ? 'rules' : 'document'
  const content = [`[${label}] ${target.relative} (${stat.size} bytes)`, '```' + languageFor(target.absolute), text, '```'].join('\n')
  return { ok: true, block: { kind, name: path.basename(target.relative), relativePath: target.relative, tokens: 0, trimmed: false, content, request } }
}

async function resolveFolderBlock(workspace: string, request: ContextMentionRequest, readDirectory?: MentionResolveInput['readDirectory']): Promise<ResolveOutcome> {
  const target = await resolveInsideWorkspace(workspace, request.path)
  if (!target.ok) return target
  const stat = await fs.promises.stat(target.absolute).catch(() => null)
  if (!stat || !stat.isDirectory()) return { ok: false, error: 'Blocked mention: the folder does not exist.' }
  const read = readDirectory || (async (dirPath: string) => {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true })
    return entries.map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() }))
  })
  const lines: string[] = []
  const topFiles: Array<{ relative: string; size: number }> = []
  let entryCount = 0
  async function walk(dir: string, depth: number) {
    if (depth > MENTION_MAX_FOLDER_DEPTH || entryCount >= MENTION_MAX_FOLDER_ENTRIES) return
    const entries = (await read(dir).catch(() => [])).slice().sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entryCount >= MENTION_MAX_FOLDER_ENTRIES) return
      if (entry.name.startsWith('.') || FOLDER_SKIP_DIRS.has(entry.name)) continue
      const absolute = path.join(dir, entry.name)
      const relative = posixRelative(workspace, absolute)
      if (isSemanticIndexExcluded(relative)) continue
      if (entry.isDirectory) {
        lines.push(`${'  '.repeat(depth)}${entry.name}/`)
        entryCount += 1
        await walk(absolute, depth + 1)
      } else {
        if (LOCK_FILES.has(entry.name.toLowerCase())) continue
        const fileStat = await fs.promises.stat(absolute).catch(() => null)
        const size = fileStat?.size ?? 0
        lines.push(`${'  '.repeat(depth)}${entry.name}${size ? ` (${size} bytes)` : ''}`)
        entryCount += 1
        topFiles.push({ relative, size })
      }
    }
  }
  await walk(target.absolute, 0)
  const top = topFiles.sort((a, b) => b.size - a.size || a.relative.localeCompare(b.relative)).slice(0, 8)
  const content = [
    `[folder] ${target.relative} (tree listing and top files only; file contents are not attached)`,
    'Tree:',
    lines.length ? lines.join('\n') : '(empty folder)',
    'Top files:',
    top.length ? top.map((file) => `- ${file.relative} (${file.size} bytes)`).join('\n') : '- none',
  ].join('\n')
  return { ok: true, block: { kind: 'folder', name: path.basename(target.relative) || target.relative, relativePath: target.relative, tokens: 0, trimmed: false, content, request } }
}

async function resolveSymbolBlock(workspace: string, request: ContextMentionRequest): Promise<ResolveOutcome> {
  const symbol = String(request.symbol || '').trim()
  if (!/^[A-Za-z_$][\w$]*$/.test(symbol)) return { ok: false, error: 'Blocked mention: an invalid symbol name was requested.' }
  const target = await resolveInsideWorkspace(workspace, request.path)
  if (!target.ok) return target
  const stat = await fs.promises.stat(target.absolute).catch(() => null)
  if (!stat || !stat.isFile()) return { ok: false, error: 'Blocked mention: the symbol file does not exist.' }
  if (stat.size > MENTION_MAX_FILE_BYTES) return { ok: false, error: 'Blocked mention: files larger than 512 KB cannot be attached.' }
  const text = await fs.promises.readFile(target.absolute, 'utf8').catch(() => '')
  if (!text) return { ok: false, error: 'Blocked mention: the symbol file is empty.' }
  const lines = text.split(/\r?\n/)
  const matcher = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
  const requested = Math.max(1, Math.trunc(Number(request.line) || 1))
  let lineNumber = requested <= lines.length && matcher.test(lines[requested - 1]) ? requested : lines.findIndex((line) => matcher.test(line)) + 1
  if (!lineNumber) return { ok: false, error: `Blocked mention: symbol ${symbol} was not found in the file.` }
  const from = Math.max(0, lineNumber - 1 - 3)
  const to = Math.min(lines.length, lineNumber - 1 + MENTION_MAX_SYMBOL_LINES)
  const snippet = lines.slice(from, to).join('\n')
  const content = [`[symbol] ${symbol} — ${target.relative}:${lineNumber}`, '```' + languageFor(target.absolute), snippet, '```'].join('\n')
  return { ok: true, block: { kind: 'symbol', name: symbol, relativePath: `${target.relative}:${lineNumber}`, tokens: 0, trimmed: false, content, request } }
}

async function resolveDiffBlock(workspace: string, request: ContextMentionRequest, readGitDiff?: MentionResolveInput['readGitDiff']): Promise<ResolveOutcome> {
  if (!readGitDiff) return { ok: false, error: 'Git diff is unavailable.' }
  const scope = request.scope === 'staged' ? 'staged' : request.scope === 'file' ? 'file' : 'working'
  let filePath: string | undefined
  let label = scope === 'staged' ? 'staged' : 'working tree'
  if (scope === 'file') {
    const target = await resolveInsideWorkspace(workspace, request.path)
    if (!target.ok) return target
    filePath = target.relative
    label = target.relative
  }
  const diff = await readGitDiff(scope, filePath)
  if (typeof diff !== 'string') return { ok: false, error: diff.error || 'Could not read the git diff.' }
  const text = diff.trim() ? truncateText(diff, MENTION_MAX_DIFF_CHARS) : `(no ${label} changes)`
  const content = [`[git diff] ${label}`, '```diff', text, '```'].join('\n')
  const name = scope === 'staged' ? 'Staged diff' : scope === 'working' ? 'Working tree diff' : `${filePath} (diff)`
  const relativePath = scope === 'file' ? String(filePath) : label
  return { ok: true, block: { kind: 'diff', name, relativePath, tokens: 0, trimmed: false, content, request } }
}

async function resolveCodebaseBlock(workspace: string, request: ContextMentionRequest, query: string, codebase?: MentionResolveInput['codebase']): Promise<ResolveOutcome> {
  const trimmedQuery = String(query || '').trim()
  if (!trimmedQuery) {
    const content = `[codebase] Local semantic index will be searched with the message text (top ${MENTION_CODEBASE_TOP_K} chunks).`
    return { ok: true, block: { kind: 'codebase', name: 'codebase', relativePath: 'codebase', tokens: 0, trimmed: false, content, request } }
  }
  if (!codebase) return { ok: false, error: '@codebase needs the local semantic codebase index. Enable it in Settings → Context & Rules → Indexing.' }
  const result = await codebase(trimmedQuery, MENTION_CODEBASE_TOP_K)
  if ('error' in result) return { ok: false, error: result.error }
  const hits = result.hits.filter((hit) => {
    const absolute = path.resolve(workspace, hit.path)
    return isPathInsideWorkspace(workspace, absolute) && !isExcludedMentionPath(workspace, absolute)
  }).slice(0, MENTION_CODEBASE_TOP_K)
  const lines = [`[codebase] "${trimmedQuery.slice(0, 120)}" (top ${hits.length} chunks from the local semantic index)`]
  for (const hit of hits) {
    lines.push(`${hit.path}:${hit.startLine}-${hit.endLine} (score ${hit.score})`)
    lines.push(truncateText(String(hit.snippet || '').trim(), 400))
  }
  if (hits.length === 0) lines.push('(no semantic matches)')
  const content = lines.join('\n')
  return { ok: true, block: { kind: 'codebase', name: 'codebase', relativePath: 'codebase', tokens: 0, trimmed: false, content, request } }
}

function formatTokens(block: ResolvedBlock): number {
  return estimateMentionTokens(block.content)
}

function applyBudget(blocks: ResolvedBlock[], budgetTokens: number): { totalTokens: number; blocked: boolean } {
  const budgetChars = Math.max(1, Math.round(budgetTokens)) * 4
  const trimmable = new Set(['file', 'document', 'rules', 'diff', 'codebase'])
  const suffixLength = MENTION_TRIM_SUFFIX.length
  const state = blocks.map((block) => ({ block, length: block.content.length }))
  let totalChars = state.reduce((sum, item) => sum + item.length, 0)
  while (totalChars > budgetChars) {
    const candidates = state.filter((item) => trimmable.has(item.block.kind) && item.length > MENTION_TRIM_MIN_CHARS + suffixLength)
    if (candidates.length === 0) break
    const largest = candidates.reduce((best, item) => (item.length > best.length ? item : best))
    const otherChars = totalChars - largest.length
    const baseBody = largest.length - (largest.block.trimmed ? suffixLength : 0)
    const maxBody = budgetChars - otherChars - suffixLength
    const nextBody = Math.max(MENTION_TRIM_MIN_CHARS, Math.min(baseBody - 1, maxBody))
    if (nextBody >= baseBody) break
    largest.block.content = `${truncateText(largest.block.fullContent, nextBody)}${MENTION_TRIM_SUFFIX}`
    largest.block.trimmed = true
    largest.length = largest.block.content.length
    totalChars = state.reduce((sum, item) => sum + item.length, 0)
  }
  const totalTokens = blocks.reduce((sum, block) => sum + formatTokens(block), 0)
  return { totalTokens, blocked: totalChars > budgetChars }
}

export async function resolveContextMentions(input: MentionResolveInput): Promise<ResolveContextMentionsResponse> {
  const workspace = String(input.workspace || '').trim()
  if (!workspace) return { ok: false, error: 'Open a workspace first.' }
  const requests = Array.isArray(input.mentions) ? input.mentions : []
  if (requests.length > MAX_MENTIONS_PER_MESSAGE) return { ok: false, error: `Too many mentions (maximum ${MAX_MENTIONS_PER_MESSAGE}).` }
  const budgetTokens = Math.max(1, Math.round(Number(input.budgetTokens) || 0))
  const blocks: ResolvedBlock[] = []
  const seen = new Set<string>()
  for (const raw of requests) {
    const request: ContextMentionRequest = {
      kind: raw?.kind,
      ...(typeof raw?.path === 'string' ? { path: raw.path } : {}),
      ...(raw?.line !== undefined ? { line: Number(raw.line) } : {}),
      ...(typeof raw?.symbol === 'string' ? { symbol: raw.symbol } : {}),
      ...(typeof raw?.scope === 'string' ? { scope: raw.scope } : {}),
    }
    const id = mentionId(request)
    if (seen.has(id)) continue
    seen.add(id)
    let outcome: ResolveOutcome
    switch (request.kind) {
      case 'file':
      case 'document':
      case 'rules':
        outcome = await resolveFileBlock(workspace, request)
        break
      case 'folder':
        outcome = await resolveFolderBlock(workspace, request, input.readDirectory)
        break
      case 'symbol':
        outcome = await resolveSymbolBlock(workspace, request)
        break
      case 'diff':
        outcome = await resolveDiffBlock(workspace, request, input.readGitDiff)
        break
      case 'codebase':
        outcome = await resolveCodebaseBlock(workspace, request, input.query || '', input.codebase)
        break
      default:
        return { ok: false, error: 'Unsupported mention kind.' }
    }
    if (!outcome.ok) return { ok: false, error: outcome.error }
    const block = outcome.block
    blocks.push({ ...block, id, tokens: 0, fullContent: block.content })
  }
  const { totalTokens, blocked } = applyBudget(blocks, budgetTokens)
  for (const block of blocks) block.tokens = formatTokens(block)
  const mentions: ResolvedContextMention[] = blocks.map(({ fullContent: _fullContent, ...block }) => block)
  const message = blocked
    ? `Attached context is ${totalTokens} tokens, over the ${budgetTokens}-token mention budget. Remove a mention or raise the mention budget in Settings.`
    : undefined
  return { ok: true, mentions, totalTokens, budgetTokens, blocked, ...(message ? { message } : {}) }
}
