import type { FileEntry } from '../types'
import { isAllowedContextPath, isProtectedContextPath } from './composerAddMenu'

export type ContextMentionKind = 'folder' | 'document' | 'rules'

export type ContextMentionItem = {
  path: string
  relativePath: string
  name: string
  isDirectory: boolean
  kind: ContextMentionKind
  score: number
}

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

function kindFor(item: FileEntry): ContextMentionKind {
  if (item.name.toLocaleLowerCase() === 'agents.md') return 'rules'
  if (item.isDirectory) return 'folder'
  const dot = item.name.lastIndexOf('.')
  return dot >= 0 && DOCUMENT_EXTENSIONS.has(item.name.slice(dot).toLocaleLowerCase()) ? 'document' : 'document'
}

function scoreItem(item: ContextMentionItem, query: string): number {
  const needle = normalize(query).replace(/^@/, '')
  if (!needle) return item.kind === 'rules' ? 100 : item.kind === 'document' ? 80 : 60
  const path = item.relativePath.toLocaleLowerCase()
  const name = item.name.toLocaleLowerCase()
  if (path === needle || name === needle) return 1000
  if (path.startsWith(needle)) return 800
  if (name.startsWith(needle)) return 700
  if (path.includes(needle)) return 500
  if (name.includes(needle)) return 400
  return 0
}

/** Build safe, ranked @-mention candidates from the workspace inventory. */
export function buildContextMentionItems(
  files: FileEntry[],
  workspacePath: string,
  query = '',
  limit = 80,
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
    .slice(0, Math.max(1, Math.min(200, limit)))
}
