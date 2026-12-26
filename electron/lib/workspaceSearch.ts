/**
 * Workspace text search for the Search/Replace panel.
 * Respects .gitignore, TEXT_EXTS, size cap; supports include/exclude globs and cancel.
 */
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import {
  buildSearchRegExp,
  findMatchesInContent,
  pathMatchesGlobs,
  type FileFingerprint,
  type SkippedFile,
  type WorkspaceSearchMatch,
  type WorkspaceSearchOptions,
  WORKSPACE_SEARCH_DEFAULT_LIMIT,
} from '../../src/lib/workspaceSearchReplace'
import { assertInWorkspace } from './workspaceGuard'
import { isSemanticIndexExcluded } from '../semanticIndex'

const TEXT_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md', '.css', '.scss', '.html',
  '.py', '.go', '.rs', '.java', '.kt', '.swift', '.c', '.cpp', '.h', '.hpp', '.cs',
  '.rb', '.php', '.sh', '.ps1', '.sql', '.yaml', '.yml', '.toml', '.ini', '.env',
])
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'dist-electron', 'release', 'coverage', '.vite', '.next', 'out', 'build', 'target'])
export const WORKSPACE_SEARCH_MAX_FILE_BYTES = 500_000
const MAX_FILES = 5000

type IgnoreRule = { pattern: string; negated: boolean; directory: boolean }

function relative(root: string, file: string): string {
  return path.relative(root, file).replace(/\\/g, '/')
}

function globRegExp(pattern: string): RegExp {
  let source = ''
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === '*') source += '.*'
    else if (char === '?') source += '.'
    else source += /[\\^$+?.()|[\]{}]/.test(char) ? `\\${char}` : char
  }
  return new RegExp(`^${source}$`, 'i')
}

function ignoredByGitignore(relativePath: string, isDirectory: boolean, rules: IgnoreRule[]): boolean {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '')
  let ignored = false
  for (const rule of rules) {
    if (rule.directory && !isDirectory && !normalized.startsWith(`${rule.pattern}/`)) continue
    const parts = normalized.split('/')
    const target = rule.pattern.includes('/') ? normalized : parts[parts.length - 1] || normalized
    if (globRegExp(rule.pattern).test(target) || (rule.directory && normalized.startsWith(`${rule.pattern}/`))) ignored = !rule.negated
  }
  return ignored
}

async function readGitignore(root: string): Promise<IgnoreRule[]> {
  const content = await fs.promises.readFile(path.join(root, '.gitignore'), 'utf8').catch(() => '')
  return content.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#')).map((line) => {
    const negated = line.startsWith('!')
    const raw = negated ? line.slice(1) : line
    const directory = /\/$/.test(raw)
    const pattern = raw.replace(/^\//, '').replace(/\/$/, '')
    return { pattern, negated, directory }
  }).filter((rule) => rule.pattern && !rule.pattern.startsWith('['))
}

function insideRoot(root: string, candidate: string): boolean {
  const relativePath = path.relative(root, candidate)
  return relativePath === '' || (!relativePath.startsWith('..') && !path.isAbsolute(relativePath))
}

function isTextFile(file: string): boolean {
  return TEXT_EXTS.has(path.extname(file).toLowerCase())
}

function isBinaryBuffer(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8000))
  return sample.includes(0)
}

export type WorkspaceSearchResult = {
  matches: WorkspaceSearchMatch[]
  truncated: boolean
  skipped: SkippedFile[]
  fingerprints: Record<string, FileFingerprint>
  filesSearched: number
}

export async function searchWorkspaceFiles(
  root: string | string[],
  options: WorkspaceSearchOptions,
  signal?: AbortSignal,
): Promise<WorkspaceSearchResult> {
  const inputRoots = (Array.isArray(root) ? root : [root]).filter((item) => typeof item === 'string' && item.trim())
  if (inputRoots.length === 0) throw new Error('Open a folder before searching.')
  const workspaces: Array<{ path: string; label: string }> = []
  for (const item of inputRoots) {
    const guarded = await assertInWorkspace(item, inputRoots)
    if (!workspaces.some((entry) => pathKeyOf(entry.path) === pathKeyOf(guarded))) {
      workspaces.push({ path: guarded, label: path.basename(guarded) || guarded })
    }
  }
  const query = String(options.query || '')
  if (!query.trim()) {
    return { matches: [], truncated: false, skipped: [], fingerprints: {}, filesSearched: 0 }
  }
  let regexp: RegExp
  try {
    regexp = buildSearchRegExp(query, options)
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : 'Invalid regular expression.')
  }
  const limit = Math.max(1, Number(options.limit) || WORKSPACE_SEARCH_DEFAULT_LIMIT)
  const includeGlobs = options.includeGlobs || []
  const excludeGlobs = options.excludeGlobs || []
  const replaceTemplate = options.replace || ''
  const matches: WorkspaceSearchMatch[] = []
  const skipped: SkippedFile[] = []
  const fingerprints: Record<string, FileFingerprint> = {}
  let filesSearched = 0
  let truncated = false
  let fileCount = 0

  // Each root has its own .gitignore rules, #86 exclusions, and symlink boundary.
  for (const entry of workspaces) {
    if (signal?.aborted || truncated || fileCount >= MAX_FILES) break
    const workspace = entry.path
    const label = entry.label
    const rules = await readGitignore(workspace)
    const realRoot = await fs.promises.realpath(workspace).catch(() => workspace)
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (signal?.aborted || truncated || fileCount >= MAX_FILES || depth > 10) return
      const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const item of entries) {
        if (signal?.aborted || truncated) return
        if (item.name.startsWith('.')) continue
        const file = path.join(dir, item.name)
        const relativePath = relative(workspace, file)
        if (item.isDirectory()) {
          if (!SKIP_DIRS.has(item.name) && !ignoredByGitignore(relativePath, true, rules) && !isSemanticIndexExcluded(relativePath)) {
            const realDir = await fs.promises.realpath(file).catch(() => '')
            if (realDir && insideRoot(realRoot, realDir)) await walk(file, depth + 1)
          }
          continue
        }
        if (ignoredByGitignore(relativePath, false, rules)) {
          skipped.push({ path: file, reason: 'ignored' })
          continue
        }
        if (isSemanticIndexExcluded(relativePath)) continue
        if (!pathMatchesGlobs(relativePath, includeGlobs, excludeGlobs)) continue
        if (!isTextFile(file)) {
          skipped.push({ path: file, reason: 'binary' })
          continue
        }
        const stat = await fs.promises.stat(file).catch(() => null)
        if (!stat) {
          skipped.push({ path: file, reason: 'unreadable' })
          continue
        }
        if (stat.size > WORKSPACE_SEARCH_MAX_FILE_BYTES) {
          skipped.push({ path: file, reason: 'large' })
          continue
        }
        const realFile = await fs.promises.realpath(file).catch(() => '')
        if (!realFile || !insideRoot(realRoot, realFile)) continue
        fileCount += 1
        const buffer = await fs.promises.readFile(file).catch(() => null)
        if (!buffer) {
          skipped.push({ path: file, reason: 'unreadable' })
          continue
        }
        if (isBinaryBuffer(buffer)) {
          skipped.push({ path: file, reason: 'binary' })
          continue
        }
        const content = buffer.toString('utf8')
        filesSearched += 1
        fingerprints[file] = {
          mtimeMs: Math.round(stat.mtimeMs),
          size: stat.size,
          hash: crypto.createHash('sha1').update(buffer).digest('hex'),
        }
        const remaining = limit - matches.length
        if (remaining <= 0) {
          truncated = true
          return
        }
        const found = findMatchesInContent(file, content, regexp, replaceTemplate, remaining + 1)
          .map((match) => ({ ...match, root: label }))
        if (found.length > remaining) {
          matches.push(...found.slice(0, remaining))
          truncated = true
          return
        }
        matches.push(...found)
        if (matches.length >= limit) {
          truncated = true
          return
        }
      }
    }
    await walk(workspace, 0)
  }
  if (signal?.aborted) {
    const abortError = new Error('Search cancelled.')
    abortError.name = 'AbortError'
    throw abortError
  }
  return { matches, truncated, skipped, fingerprints, filesSearched }
}

function pathKeyOf(value: string): string {
  const normalized = path.resolve(value).replace(/[\\/]+$/, '')
  return process.platform === 'win32' || process.platform === 'darwin' ? normalized.toLowerCase() : normalized
}

export async function readWorkspaceFileFingerprint(root: string | string[], filePath: string): Promise<FileFingerprint | { error: string }> {
  try {
    const roots = Array.isArray(root) ? root : [root]
    const target = await assertInWorkspace(filePath, roots)
    const buffer = await fs.promises.readFile(target)
    const stat = await fs.promises.stat(target)
    return {
      mtimeMs: Math.round(stat.mtimeMs),
      size: stat.size,
      hash: crypto.createHash('sha1').update(buffer).digest('hex'),
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}
