/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */

/** Mode of the command palette: quick-open file search or command list. */
export type PaletteMode = 'files' | 'commands'

export type PaletteFile = { name: string; path: string; isDirectory?: boolean }

export type PaletteSearchCommand = { label: string; description?: string; category: string }

/** Maximum number of file rows kept for quick-open. Large trees are capped before rendering. */
export const MAX_FILE_RESULTS = 100
/** Maximum number of remembered recent files. */
export const MAX_RECENT_FILES = 20
/** Delay before the quick-open file filter runs again. */
export const FILE_FILTER_DEBOUNCE_MS = 100

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '')
}

/** True when the path is inside one of the open workspace roots. */
export function isInsideWorkspaceRoot(filePath: string, roots: string | string[] | null | undefined): boolean {
  const list = (Array.isArray(roots) ? roots : roots ? [roots] : []).map(normalizePath).filter(Boolean)
  const target = normalizePath(filePath).toLowerCase()
  if (!target) return false
  return list.some((root) => {
    const base = root.toLowerCase()
    return target === base || target.startsWith(`${base}/`)
  })
}

function relativeToRoots(filePath: string, roots: string[]): string {
  const target = normalizePath(filePath)
  const lower = target.toLowerCase()
  for (const root of roots) {
    const base = normalizePath(root)
    const baseLower = base.toLowerCase()
    if (baseLower && lower.startsWith(`${baseLower}/`)) return target.slice(base.length + 1)
  }
  return target
}

/**
 * Fuzzy subsequence match. Every query character must appear in order in the text.
 * Returns a score (higher is better) or null when the query does not match.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const needle = query.trim().toLowerCase()
  if (!needle) return 0
  const haystack = text.toLowerCase()
  if (needle.length > haystack.length) return null
  let score = 0
  let fromIndex = 0
  let previousMatch = -2
  for (const char of needle) {
    const found = haystack.indexOf(char, fromIndex)
    if (found === -1) return null
    score += 1
    if (found === previousMatch + 1) score += 4
    if (found === 0) score += 6
    else {
      const before = haystack[found - 1]
      if (before === '/' || before === '\\' || before === '_' || before === '-' || before === '.' || before === ' ') score += 5
      const original = text[found]
      if (original && original !== original.toLowerCase()) score += 3
    }
    previousMatch = found
    fromIndex = found + 1
  }
  score -= Math.min(20, Math.floor(haystack.length / 20))
  return score
}

/**
 * Rank workspace files for quick-open.
 * - Only files inside the open workspace roots are listed.
 * - Recent files get a large boost and come first when the query is empty.
 * - The result is capped at `limit`.
 */
export function rankWorkspaceFiles(
  files: PaletteFile[],
  workspaceRoots: string | string[] | null | undefined,
  query: string,
  recentFiles: string[] = [],
  limit = MAX_FILE_RESULTS,
): PaletteFile[] {
  const roots = (Array.isArray(workspaceRoots) ? workspaceRoots : workspaceRoots ? [workspaceRoots] : []).map(normalizePath).filter(Boolean)
  if (roots.length === 0 || limit <= 0) return []
  const recentIndex = new Map<string, number>()
  recentFiles.forEach((path, index) => { if (!recentIndex.has(path)) recentIndex.set(path, index) })
  const candidates = files.filter((file) => !file.isDirectory && isInsideWorkspaceRoot(file.path, roots))
  const trimmed = query.trim()
  if (!trimmed) {
    const ordered = [...candidates].sort((a, b) => {
      const aRecent = recentIndex.get(a.path)
      const bRecent = recentIndex.get(b.path)
      if (aRecent !== undefined && bRecent !== undefined) return aRecent - bRecent
      if (aRecent !== undefined) return -1
      if (bRecent !== undefined) return 1
      return relativeToRoots(a.path, roots).localeCompare(relativeToRoots(b.path, roots))
    })
    return ordered.slice(0, limit)
  }
  const scored: Array<{ file: PaletteFile; score: number; recent: number }> = []
  for (const file of candidates) {
    const relative = relativeToRoots(file.path, roots)
    const relativeScore = fuzzyScore(trimmed, relative)
    const nameScore = fuzzyScore(trimmed, file.name)
    if (relativeScore === null && nameScore === null) continue
    let score = Math.max(relativeScore ?? Number.NEGATIVE_INFINITY, nameScore === null ? Number.NEGATIVE_INFINITY : nameScore + 1)
    const recent = recentIndex.get(file.path)
    if (recent !== undefined) score += 1000 - Math.min(999, recent)
    scored.push({ file, score, recent: recent ?? Number.MAX_SAFE_INTEGER })
  }
  scored.sort((a, b) => b.score - a.score || a.recent - b.recent || a.file.path.localeCompare(b.file.path))
  return scored.slice(0, limit).map((item) => item.file)
}

/** Filter commands by a fuzzy match on label, description, or category. Keeps the given order. */
export function filterPaletteCommands<T extends PaletteSearchCommand>(commands: T[], query: string): T[] {
  const trimmed = query.trim()
  if (!trimmed) return commands
  return commands.filter((command) =>
    fuzzyScore(trimmed, command.label) !== null ||
    (command.description ? fuzzyScore(trimmed, command.description) !== null : false) ||
    fuzzyScore(trimmed, command.category) !== null
  )
}
