import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { WorkspaceRule, WorkspaceRules } from '../src/types'

const MAX_RULE_FILES = 24
const MAX_RULE_CHARS = 12_000
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'dist-electron', 'release', 'coverage', 'out', 'build', 'target'])

export function redactWorkspaceContext(value: string): string {
  return value
    .replace(/(api[_-]?key|access[_-]?token|secret|password|private[_-]?key)\s*[:=]\s*[^\s\n]+/gi, '$1: [redacted]')
    .replace(/\b[A-Z][A-Z0-9_]{2,}\s*=\s*[^\s\n]+/g, '[redacted-key-value]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/gi, '[redacted-private-key]')
    .replace(/\b(sk|pk|ghp|github_pat|AIza)[A-Za-z0-9_-]{8,}\b/g, '[redacted-token]')
}

function relative(root: string, file: string): string {
  return path.relative(root, file).replace(/\\/g, '/') || 'AGENTS.md'
}

function isInside(root: string, file: string): boolean {
  const rel = path.relative(root, file)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

async function findRuleFiles(workspace: string): Promise<string[]> {
  const root = path.resolve(workspace)
  // macOS commonly exposes temporary directories through a symlink such as
  // /var -> /private/var. Compare real paths for containment while retaining
  // the logical workspace path for user-facing rule names.
  const realRoot = await fs.promises.realpath(root).catch(() => root)
  const result: string[] = []
  async function walk(dir: string, depth: number): Promise<void> {
    if (result.length >= MAX_RULE_FILES || depth > 8) return
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (result.length >= MAX_RULE_FILES) break
      if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) {
        await walk(path.join(dir, entry.name), depth + 1)
        continue
      }
      if (entry.isFile() && entry.name.toLocaleLowerCase() === 'agents.md') {
        const candidate = path.join(dir, entry.name)
        const real = await fs.promises.realpath(candidate).catch(() => '')
        if (real && isInside(realRoot, real)) result.push(candidate)
      }
    }
  }
  await walk(root, 0)
  return result.sort((a, b) => relative(root, a).localeCompare(relative(root, b)))
}

function relevantToMention(root: string, ruleFile: string, mentions: string[]): boolean {
  if (relative(root, ruleFile) === 'AGENTS.md') return true
  if (mentions.length === 0) return false
  const scope = path.dirname(ruleFile)
  return mentions.some((mention) => {
    const target = path.resolve(root, mention)
    return isInside(scope, target) || isInside(scope, path.dirname(target))
  })
}

/** Load workspace-local AGENTS.md files without network access or unbounded context. */
export async function loadWorkspaceRules(workspace: string, mentions: string[] = []): Promise<WorkspaceRules> {
  const root = path.resolve(workspace)
  const files = await findRuleFiles(root)
  const rules: WorkspaceRule[] = []
  let remaining = MAX_RULE_CHARS
  for (const file of files) {
    if (!relevantToMention(root, file, mentions) || remaining <= 0) continue
    const raw = await fs.promises.readFile(file, 'utf8').catch(() => '')
    if (!raw) continue
    const content = redactWorkspaceContext(raw).slice(0, Math.min(4_000, remaining))
    rules.push({ path: relative(root, file), content })
    remaining -= content.length
  }
  const content = rules.map((rule) => `Rules from ${rule.path}:\n${rule.content}`).join('\n\n').slice(0, MAX_RULE_CHARS)
  return {
    version: 1,
    workspace: root,
    updatedAt: Date.now(),
    fingerprint: crypto.createHash('sha256').update(rules.map((rule) => `${rule.path}:${rule.content}`).join('\n')).digest('hex'),
    rules,
    content,
  }
}
