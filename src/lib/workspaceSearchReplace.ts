/**
 * Workspace search/replace helpers (pure). Used by UI tests and the Electron walker.
 */

export type WorkspaceSearchOptions = {
  query: string
  replace?: string
  regex?: boolean
  caseSensitive?: boolean
  wholeWord?: boolean
  includeGlobs?: string[]
  excludeGlobs?: string[]
  limit?: number
}

export type WorkspaceSearchMatch = {
  id: string
  path: string
  line: number
  column: number
  endColumn: number
  matchText: string
  /** Full line before replacement. */
  lineBefore: string
  /** Full line after applying replace template to this match only. */
  lineAfter: string
}

export type FileFingerprint = {
  mtimeMs: number
  size: number
  hash: string
}

export type SkippedFile = {
  path: string
  reason: 'binary' | 'large' | 'unreadable' | 'ignored'
}

const DEFAULT_LIMIT = 500

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function buildSearchRegExp(query: string, options: Pick<WorkspaceSearchOptions, 'regex' | 'caseSensitive' | 'wholeWord'>): RegExp {
  const source = options.regex ? query : escapeRegExp(query)
  const wrapped = options.wholeWord ? `(?<![A-Za-z0-9_$])(?:${source})(?![A-Za-z0-9_$])` : source
  const flags = options.caseSensitive ? 'g' : 'gi'
  return new RegExp(wrapped, flags)
}

/** Simple glob: `*` and `?` only; `**` matches across `/`. Case-insensitive path match. */
export function globToRegExp(glob: string): RegExp {
  const normalized = glob.replace(/\\/g, '/').trim()
  let source = '^'
  for (let i = 0; i < normalized.length; i++) {
    const char = normalized[i]
    if (char === '*' && normalized[i + 1] === '*') {
      source += '.*'
      i++
      if (normalized[i + 1] === '/') i++
    } else if (char === '*') source += '[^/]*'
    else if (char === '?') source += '[^/]'
    else source += escapeRegExp(char)
  }
  source += '$'
  return new RegExp(source, 'i')
}

export function pathMatchesGlobs(relativePath: string, includeGlobs: string[] = [], excludeGlobs: string[] = []): boolean {
  const normalized = relativePath.replace(/\\/g, '/')
  if (excludeGlobs.length && excludeGlobs.some((glob) => glob.trim() && globToRegExp(glob.trim()).test(normalized))) {
    return false
  }
  if (!includeGlobs.length || includeGlobs.every((glob) => !glob.trim())) return true
  return includeGlobs.some((glob) => glob.trim() && globToRegExp(glob.trim()).test(normalized))
}

/** Expand `$1`…`$9` and `$&` from a RegExp match (VS Code-style). */
export function expandReplaceTemplate(template: string, match: RegExpExecArray): string {
  return template.replace(/\$(\d|&)/g, (_whole, token: string) => {
    if (token === '&') return match[0]
    const index = Number(token)
    return match[index] ?? ''
  })
}

export function findMatchesInContent(
  filePath: string,
  content: string,
  regexp: RegExp,
  replaceTemplate = '',
  limit = DEFAULT_LIMIT,
): WorkspaceSearchMatch[] {
  const matches: WorkspaceSearchMatch[] = []
  const lines = content.split(/\r?\n/)
  let absoluteOffset = 0
  for (let lineIndex = 0; lineIndex < lines.length && matches.length < limit; lineIndex++) {
    const line = lines[lineIndex]
    regexp.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = regexp.exec(line)) && matches.length < limit) {
      if (match[0].length === 0) {
        regexp.lastIndex += 1
        if (regexp.lastIndex > line.length) break
        continue
      }
      const replaced = expandReplaceTemplate(replaceTemplate, match)
      const lineAfter = `${line.slice(0, match.index)}${replaced}${line.slice(match.index + match[0].length)}`
      matches.push({
        id: `${filePath}:${lineIndex + 1}:${match.index}:${absoluteOffset + match.index}`,
        path: filePath,
        line: lineIndex + 1,
        column: match.index + 1,
        endColumn: match.index + match[0].length + 1,
        matchText: match[0],
        lineBefore: line,
        lineAfter,
      })
      if (!regexp.global) break
    }
    absoluteOffset += line.length + 1
  }
  return matches
}

/** Apply selected matches to one file’s content (right-to-left so offsets stay valid). */
export function applySelectedMatchesToContent(
  content: string,
  matches: WorkspaceSearchMatch[],
  replaceTemplate: string,
  regexpFactory: () => RegExp,
): string {
  const lines = content.split(/\r?\n/)
  const byLine = new Map<number, WorkspaceSearchMatch[]>()
  for (const match of matches) {
    const list = byLine.get(match.line) || []
    list.push(match)
    byLine.set(match.line, list)
  }
  for (const [lineNumber, lineMatches] of byLine) {
    const index = lineNumber - 1
    if (index < 0 || index >= lines.length) continue
    let line = lines[index]
    const ordered = [...lineMatches].sort((a, b) => b.column - a.column)
    for (const item of ordered) {
      const regexp = regexpFactory()
      regexp.lastIndex = 0
      let found: RegExpExecArray | null
      let applied = false
      while ((found = regexp.exec(line))) {
        if (found.index + 1 === item.column && found[0] === item.matchText) {
          const replaced = expandReplaceTemplate(replaceTemplate, found)
          line = `${line.slice(0, found.index)}${replaced}${line.slice(found.index + found[0].length)}`
          applied = true
          break
        }
        if (!regexp.global) break
      }
      if (!applied && item.lineBefore === lines[index]) {
        // Fallback: use precomputed lineAfter when the line is unchanged since search.
        line = item.lineAfter
      }
    }
    lines[index] = line
  }
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  return lines.join(newline)
}

export function groupMatchesByFile(matches: WorkspaceSearchMatch[]): Map<string, WorkspaceSearchMatch[]> {
  const groups = new Map<string, WorkspaceSearchMatch[]>()
  for (const match of matches) {
    const list = groups.get(match.path) || []
    list.push(match)
    groups.set(match.path, list)
  }
  return groups
}

export function parseGlobList(value: string): string[] {
  return value.split(/[,;\n]/).map((part) => part.trim()).filter(Boolean)
}

export { DEFAULT_LIMIT as WORKSPACE_SEARCH_DEFAULT_LIMIT }
