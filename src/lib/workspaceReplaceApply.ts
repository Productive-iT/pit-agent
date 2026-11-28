/**
 * Apply workspace replace: open tabs → buffer (dirty); closed → fs:writeFile.
 * Skips stale files (line content / size changed since search); session undo for disk writes.
 */
import {
  applySelectedMatchesToContent,
  buildSearchRegExp,
  groupMatchesByFile,
  type FileFingerprint,
  type WorkspaceSearchMatch,
  type WorkspaceSearchOptions,
} from './workspaceSearchReplace'

export type ReplaceApplyStatus = 'replaced' | 'skipped' | 'failed'

export type ReplaceFileResult = {
  path: string
  status: ReplaceApplyStatus
  reason?: string
  matchCount: number
  wroteDisk: boolean
}

export type DiskUndoEntry = {
  path: string
  original: string
  /** Content written at apply time; undo skips if disk no longer matches this. */
  written: string
}

export type ReplaceApplySummary = {
  results: ReplaceFileResult[]
  undoables: DiskUndoEntry[]
}

export type ReplaceApplyDeps = {
  openPaths: Set<string>
  getOpenContent: (path: string) => string | undefined
  applyToOpenTab: (path: string, content: string) => void
  readFile: (path: string) => Promise<{ content: string } | { error: string }>
  writeFile: (path: string, content: string) => Promise<{ success: boolean } | { error: string; code?: string }>
  fingerprints: Record<string, FileFingerprint>
}

export function isStaleFileContent(
  content: string,
  matches: WorkspaceSearchMatch[],
  fingerprint?: FileFingerprint,
): boolean {
  if (fingerprint && content.length !== fingerprint.size) return true
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/)
  return matches.some((match) => lines[match.line - 1] !== match.lineBefore)
}

export async function applyWorkspaceReplace(
  matches: WorkspaceSearchMatch[],
  options: Pick<WorkspaceSearchOptions, 'query' | 'regex' | 'caseSensitive' | 'wholeWord' | 'replace'>,
  deps: ReplaceApplyDeps,
): Promise<ReplaceApplySummary> {
  const replaceTemplate = options.replace || ''
  const groups = groupMatchesByFile(matches)
  const results: ReplaceFileResult[] = []
  const undoables: DiskUndoEntry[] = []
  const regexpFactory = () => buildSearchRegExp(options.query, options)

  for (const [filePath, fileMatches] of groups) {
    const matchCount = fileMatches.length
    try {
      if (deps.openPaths.has(filePath)) {
        const current = deps.getOpenContent(filePath)
        if (current == null) {
          results.push({ path: filePath, status: 'failed', reason: 'Open tab has no buffer.', matchCount, wroteDisk: false })
          continue
        }
        const next = applySelectedMatchesToContent(current, fileMatches, replaceTemplate, regexpFactory)
        deps.applyToOpenTab(filePath, next)
        results.push({ path: filePath, status: 'replaced', matchCount, wroteDisk: false })
        continue
      }

      const read = await deps.readFile(filePath)
      if ('error' in read) {
        results.push({ path: filePath, status: 'failed', reason: read.error, matchCount, wroteDisk: false })
        continue
      }
      if (isStaleFileContent(read.content, fileMatches, deps.fingerprints[filePath])) {
        results.push({ path: filePath, status: 'skipped', reason: 'File changed on disk since search.', matchCount, wroteDisk: false })
        continue
      }
      const next = applySelectedMatchesToContent(read.content, fileMatches, replaceTemplate, regexpFactory)
      const write = await deps.writeFile(filePath, next)
      if ('error' in write) {
        results.push({ path: filePath, status: 'failed', reason: write.error, matchCount, wroteDisk: false })
        continue
      }
      undoables.push({ path: filePath, original: read.content, written: next })
      results.push({ path: filePath, status: 'replaced', matchCount, wroteDisk: true })
    } catch (error) {
      results.push({
        path: filePath,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
        matchCount,
        wroteDisk: false,
      })
    }
  }

  return { results, undoables }
}

export async function undoDiskReplacements(
  undoables: DiskUndoEntry[],
  writeFile: (path: string, content: string) => Promise<{ success: boolean } | { error: string }>,
  readFile: (path: string) => Promise<{ content: string } | { error: string }>,
): Promise<ReplaceFileResult[]> {
  const results: ReplaceFileResult[] = []
  for (const entry of [...undoables].reverse()) {
    const current = await readFile(entry.path)
    if ('error' in current) {
      results.push({ path: entry.path, status: 'failed', reason: current.error, matchCount: 0, wroteDisk: false })
      continue
    }
    if (current.content !== entry.written) {
      results.push({
        path: entry.path,
        status: 'skipped',
        reason: 'File changed after replace.',
        matchCount: 0,
        wroteDisk: false,
      })
      continue
    }
    const write = await writeFile(entry.path, entry.original)
    if ('error' in write) {
      results.push({ path: entry.path, status: 'failed', reason: write.error, matchCount: 0, wroteDisk: false })
    } else {
      results.push({ path: entry.path, status: 'replaced', matchCount: 0, wroteDisk: true })
    }
  }
  return results
}
