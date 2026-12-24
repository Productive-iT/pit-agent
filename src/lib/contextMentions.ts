/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Pure rules for chat @-mentions (#89).
 * Shared by the renderer menu and the main-process resolver.
 */
import type { FileEntry } from '../types'
import { isAllowedContextPath, isProtectedContextPath } from './composerAddMenu'

export type ContextMentionKind = 'folder' | 'document' | 'rules' | 'file' | 'symbol' | 'diff' | 'codebase'
export type ContextMentionScope = 'working' | 'staged' | 'file'

export const MAX_MENTION_ITEMS = 50
export const MAX_MENTIONS_PER_MESSAGE = 20
export const MENTION_BUDGET_DEFAULT_TOKENS = 12000
export const MENTION_BUDGET_MIN_TOKENS = 100
export const MENTION_BUDGET_MAX_TOKENS = 200000

export const MENTION_KIND_ORDER: ContextMentionKind[] = ['rules', 'file', 'folder', 'document', 'symbol', 'diff', 'codebase']
export const MENTION_KIND_LABELS: Record<ContextMentionKind, string> = {
  rules: 'Rules',
  file: 'Files',
  folder: 'Folders',
  document: 'Documents',
  symbol: 'Symbols',
  diff: 'Git diff',
  codebase: 'Codebase',
}

export type ContextMentionItem = {
  path: string
  relativePath: string
  name: string
  isDirectory: boolean
  kind: ContextMentionKind
  score: number
  line?: number
  symbol?: string
  scope?: ContextMentionScope
  description?: string
}

export type ContextMentionRequest = {
  kind: ContextMentionKind
  path?: string
  line?: number
  symbol?: string
  scope?: ContextMentionScope
}

export type ResolvedContextMention = {
  id: string
  kind: ContextMentionKind
  name: string
  relativePath: string
  tokens: number
  trimmed: boolean
  content: string
  request: ContextMentionRequest
}

export type ResolveContextMentionsResponse =
  | { ok: true; mentions: ResolvedContextMention[]; totalTokens: number; budgetTokens: number; blocked: boolean; message?: string }
  | { ok: false; error: string }

export type SymbolMentionCandidate = { symbol: string; path: string; line: number }
export type DiffMentionCandidate = { path: string; scope: 'working' | 'staged' }

const DOCUMENT_EXTENSIONS = new Set(['.md', '.mdx', '.txt', '.rst', '.adoc', '.pdf', '.csv', '.xlsx', '.json', '.yaml', '.yml', '.toml'])

function normalize(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '').toLocaleLowerCase()
}

function relativePath(workspacePath: string, filePath: string): string {
  const root = workspacePath.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const value = filePath.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const lowerRoot = root.toLocaleLowerCase()
  const lowerValue = value.toLocaleLowerCase()
  return lowerValue === lowerRoot ? '.' : lowerValue.startsWith(`${lowerRoot}/`) ? value.slice(root.length + 1) : value
}

function baseName(filePath: string): string {
  const normalized = String(filePath || '').replace(/\\/g, '/').replace(/\/+$/, '')
  return normalized.split('/').pop() || normalized
}

function kindFor(item: FileEntry): ContextMentionKind {
  if (item.name.toLocaleLowerCase() === 'agents.md') return 'rules'
  if (item.isDirectory) return 'folder'
  const dot = item.name.lastIndexOf('.')
  return dot >= 0 && DOCUMENT_EXTENSIONS.has(item.name.slice(dot).toLocaleLowerCase()) ? 'document' : 'file'
}

/** Fuzzy subsequence score. Higher is better; 0 means no match. */
export function fuzzyScore(haystack: string, needle: string): number {
  const text = normalize(haystack)
  const query = normalize(needle).replace(/^@/, '')
  if (!query) return 1
  if (!text) return 0
  if (text === query) return 2000
  if (text.startsWith(query)) return 1500
  const substring = text.indexOf(query)
  if (substring >= 0) return Math.max(200, 900 - substring * 4)
  let cursor = 0
  let score = 0
  let gap = 0
  for (const char of query) {
    const found = text.indexOf(char, cursor)
    if (found < 0) return 0
    gap += found - cursor
    score += 20
    cursor = found + 1
  }
  return Math.max(60, score - gap * 2)
}

function scoreItem(item: ContextMentionItem, query: string): number {
  const needle = normalize(query).replace(/^@/, '')
  if (!needle) {
    return { rules: 100, document: 90, file: 85, folder: 75, symbol: 70, diff: 65, codebase: 60 }[item.kind]
  }
  const pathScore = Math.max(fuzzyScore(item.relativePath, needle), fuzzyScore(item.name, needle))
  const extra = item.kind === 'symbol' ? Math.max(fuzzyScore(item.symbol || '', needle), fuzzyScore(item.relativePath, needle), fuzzyScore(`${item.symbol || ''} ${item.relativePath}`, needle)) : 0
  const descriptionScore = item.description && /(diff|working|staged|semantic|codebase|index)/.test(normalize(needle)) ? Math.max(fuzzyScore(item.description, needle), fuzzyScore(`${item.kind} ${item.name} ${item.description}`, needle)) * 0.6 : 0
  return Math.max(pathScore, extra, descriptionScore)
}

function sortAndLimit(items: ContextMentionItem[], limit: number): ContextMentionItem[] {
  const kindOrder = (kind: ContextMentionKind) => MENTION_KIND_ORDER.indexOf(kind)
  return items
    .sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind) || b.score - a.score || a.relativePath.localeCompare(b.relativePath))
    .slice(0, Math.max(1, Math.min(MAX_MENTION_ITEMS, limit)))
}

const MAX_LIMIT = MAX_MENTION_ITEMS

/** Build safe, ranked @-mention candidates from the workspace inventory. */
export function buildContextMentionItems(
  files: FileEntry[],
  workspacePath: string,
  query = '',
  limit: number = MAX_LIMIT,
): ContextMentionItem[] {
  if (!workspacePath) return []
  return files
    .filter((item) => isAllowedContextPath(item.path, workspacePath) && !isProtectedContextPath(item.path))
    .map((item) => {
      const relative = relativePath(workspacePath, item.path)
      const candidate: ContextMentionItem = {
        path: item.path,
        relativePath: relative,
        name: item.name,
        isDirectory: item.isDirectory,
        kind: kindFor(item),
        score: 0,
      }
      return { ...candidate, score: scoreItem(candidate, query) }
    })
    .filter((item) => item.score > 0 || !query.trim())
    .sort((a, b) => b.score - a.score || a.relativePath.localeCompare(b.relativePath))
    .slice(0, Math.max(1, Math.min(MAX_MENTION_ITEMS, limit)))
}

/** Symbol candidates from repoIndex definitions, limited to safe workspace paths. */
export function buildSymbolMentionItems(
  symbols: SymbolMentionCandidate[],
  workspacePath: string,
  query = '',
  limit: number = MAX_LIMIT,
): ContextMentionItem[] {
  if (!workspacePath || symbols.length === 0) return []
  const items: ContextMentionItem[] = []
  const seen = new Set<string>()
  for (const definition of symbols) {
    const symbol = String(definition.symbol || '').trim()
    if (!symbol) continue
    const absolute = /^[a-zA-Z]:[\\/]/.test(definition.path) || definition.path.startsWith('/') ? definition.path : `${workspacePath.replace(/[\\/]+$/, '')}/${definition.path.replace(/^[\\/]+/, '')}`
    if (!isAllowedContextPath(absolute, workspacePath) || isProtectedContextPath(absolute)) continue
    const relative = relativePath(workspacePath, absolute)
    const line = Math.max(1, Math.trunc(Number(definition.line) || 1))
    const key = `${symbol}:${normalize(relative)}:${line}`
    if (seen.has(key)) continue
    seen.add(key)
    const candidate: ContextMentionItem = {
      path: absolute,
      relativePath: `${relative}:${line}`,
      name: symbol,
      isDirectory: false,
      kind: 'symbol',
      line,
      symbol,
      description: `Symbol in ${relative}`,
      score: 0,
    }
    candidate.score = scoreItem(candidate, query)
    if (candidate.score > 0 || !query.trim()) items.push(candidate)
  }
  return items.sort((a, b) => b.score - a.score || a.relativePath.localeCompare(b.relativePath) || a.name.localeCompare(b.name)).slice(0, Math.max(1, Math.min(MAX_MENTION_ITEMS, limit)))
}

/** Working tree, staged, and single-file diff candidates. */
export function buildDiffMentionItems(
  changedFiles: DiffMentionCandidate[],
  workspacePath: string,
  query = '',
  limit: number = MAX_LIMIT,
): ContextMentionItem[] {
  const items: ContextMentionItem[] = [
    { path: '', relativePath: 'working tree', name: 'Working tree diff', isDirectory: false, kind: 'diff', scope: 'working', description: 'Unstaged changes in the working tree', score: 0 },
    { path: '', relativePath: 'staged', name: 'Staged diff', isDirectory: false, kind: 'diff', scope: 'staged', description: 'Staged changes (git diff --cached)', score: 0 },
  ]
  const seen = new Set<string>()
  for (const changed of changedFiles) {
    const absolute = /^[a-zA-Z]:[\\/]/.test(changed.path) || changed.path.startsWith('/') ? changed.path : `${workspacePath.replace(/[\\/]+$/, '')}/${changed.path.replace(/^[\\/]+/, '')}`
    if (!isAllowedContextPath(absolute, workspacePath) || isProtectedContextPath(absolute)) continue
    const relative = relativePath(workspacePath, absolute)
    if (seen.has(normalize(relative))) continue
    seen.add(normalize(relative))
    items.push({
      path: absolute,
      relativePath: relative,
      name: relative,
      isDirectory: false,
      kind: 'diff',
      scope: 'file',
      description: changed.scope === 'staged' ? 'Staged diff for this file' : 'Working tree diff for this file',
      score: 0,
    })
  }
  const scored = items
    .map((item) => ({ ...item, score: scoreItem(item, query) }))
    .filter((item) => item.score > 0 || !query.trim())
  return scored.sort((a, b) => b.score - a.score || a.relativePath.localeCompare(b.relativePath)).slice(0, Math.max(1, Math.min(MAX_MENTION_ITEMS, limit)))
}

/** @codebase is offered only when the semantic index is enabled and ready. */
export function buildCodebaseMentionItems(
  query: string,
  options: { semanticIndexEnabled?: boolean; semanticIndexReady?: boolean },
): ContextMentionItem[] {
  if (options.semanticIndexEnabled !== true || options.semanticIndexReady !== true) return []
  const candidate: ContextMentionItem = {
    path: '',
    relativePath: 'codebase',
    name: 'codebase',
    isDirectory: false,
    kind: 'codebase',
    description: 'Semantic codebase search: top 8 chunks from the local index',
    score: 0,
  }
  const typed = query.trim()
  if (!typed) return [{ ...candidate, score: 60 }]
  const score = Math.max(fuzzyScore('codebase', typed), fuzzyScore('semantic codebase index search', typed))
  return score > 0 ? [{ ...candidate, score }] : []
}

export type MentionMenuInput = {
  files: FileEntry[]
  workspacePath: string
  symbols?: SymbolMentionCandidate[]
  changedFiles?: DiffMentionCandidate[]
  query?: string
  semanticIndexEnabled?: boolean
  semanticIndexReady?: boolean
  limit?: number
}

/** All mention kinds, ranked fuzzy and grouped by kind order, capped at 50 items. */
export function buildMentionMenuItems(input: MentionMenuInput): ContextMentionItem[] {
  const query = input.query || ''
  const limit = Math.max(1, Math.min(MAX_MENTION_ITEMS, input.limit ?? MAX_MENTION_ITEMS))
  if (!input.workspacePath) return []
  const items: ContextMentionItem[] = [
    ...buildContextMentionItems(input.files, input.workspacePath, query, limit),
    ...buildSymbolMentionItems((input.symbols || []).map((item) => ({ ...item })), input.workspacePath, query, limit),
    ...buildDiffMentionItems(input.changedFiles || [], input.workspacePath, query, limit),
    ...buildCodebaseMentionItems(query, { semanticIndexEnabled: input.semanticIndexEnabled, semanticIndexReady: input.semanticIndexReady }),
  ]
  return sortAndLimit(items, limit)
}

export function clampMentionBudgetTokens(value: unknown): number {
  const numeric = typeof value === 'string' && !value.trim() ? NaN : Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return MENTION_BUDGET_DEFAULT_TOKENS
  return Math.max(MENTION_BUDGET_MIN_TOKENS, Math.min(MENTION_BUDGET_MAX_TOKENS, Math.round(numeric)))
}

export function normalizeMentionSettings(settings: Record<string, unknown> = {}) {
  return { mentionBudgetTokens: clampMentionBudgetTokens(settings.mentionBudgetTokens ?? MENTION_BUDGET_DEFAULT_TOKENS) }
}

export function estimateMentionTokens(text: string): number {
  return Math.ceil(String(text || '').length / 4)
}

/** Stable mention identifier for dedupe and chip keys. */
export function mentionId(request: ContextMentionRequest): string {
  const pathKey = normalize(request.path || '')
  switch (request.kind) {
    case 'symbol':
      return `symbol:${pathKey}:${Math.max(1, Math.trunc(Number(request.line) || 1))}:${String(request.symbol || '').trim().toLocaleLowerCase()}`
    case 'diff':
      return `diff:${request.scope === 'staged' ? 'staged' : request.scope === 'file' ? 'file' : 'working'}:${request.scope === 'file' ? pathKey : ''}`
    case 'codebase':
      return 'codebase'
    default:
      return `${request.kind}:${pathKey}`
  }
}

/** Attached-context text for resolved mentions; starts with the existing header for edit stripping. */
export function contextHintFromMentions(mentions: ResolvedContextMention[]): string {
  if (mentions.length === 0) return ''
  return `Attached context:\n${mentions.map((mention) => mention.content).join('\n\n')}`
}
