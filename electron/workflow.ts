import path from 'node:path'

export type WorktreeRecord = { path: string; branch?: string; head?: string; detached?: boolean }

const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/

export function validateBranchName(name: unknown): string {
  const value = typeof name === 'string' ? name.trim() : ''
  if (!SAFE_BRANCH.test(value) || value.endsWith('/') || value.includes('..') || value.includes('\\')) {
    throw new Error('Invalid branch name')
  }
  return value
}

export function defaultWorktreePath(repoPath: string, branch: string): string {
  const safeBranch = validateBranchName(branch).replace(/\//g, '-')
  return path.join(path.resolve(repoPath), '.pit-agent-worktrees', safeBranch)
}

export function isInside(parent: string, candidate: string): boolean {
  const root = path.resolve(parent) + path.sep
  const resolved = path.resolve(candidate)
  return resolved === path.resolve(parent) || resolved.startsWith(root)
}

export function validateWorktreePath(repoPath: string, worktreePath: string): string {
  const resolved = path.resolve(worktreePath)
  const managedRoot = path.join(path.resolve(repoPath), '.pit-agent-worktrees')
  if (!isInside(managedRoot, resolved)) throw new Error('Worktrees must stay inside .pit-agent-worktrees')
  return resolved
}

export function parseWorktreePorcelain(text: string): WorktreeRecord[] {
  const records: WorktreeRecord[] = []
  let current: Partial<WorktreeRecord> | null = null
  const flush = () => {
    if (current?.path && (current.branch || current.detached)) {
      const record: WorktreeRecord = { path: current.path }
      if (current.head) record.head = current.head
      if (current.branch) record.branch = current.branch
      if (current.detached) record.detached = true
      records.push(record)
    }
    current = null
  }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) { flush(); continue }
    const [key, ...parts] = line.split(' ')
    const value = parts.join(' ')
    if (key === 'worktree') { flush(); current = { path: value } }
    else if (key === 'HEAD' && current) current.head = value
    else if (key === 'branch' && current) current.branch = value.replace(/^refs\/heads\//, '')
    else if (key === 'detached' && current) { current.detached = true; current.branch = '' }
  }
  flush()
  return records
}

export function validateDraftPr(input: { repoPath: string; branch: string; base: string; title: string; body: string }): void {
  const branch = validateBranchName(input.branch)
  const base = validateBranchName(input.base)
  if (branch === base) throw new Error('A draft PR cannot use the same branch for head and base')
  if (/^(?:main|master|trunk)$/i.test(branch)) throw new Error('The default branch cannot be used as a PR head')
  if (!input.title.trim()) throw new Error('PR title is required')
  if (input.title.length > 200 || input.body.length > 50_000) throw new Error('PR title or body is too long')
}
