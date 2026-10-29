import { describe, expect, it } from 'vitest'
import { defaultWorktreePath, parseWorktreePorcelain, validateBranchName, validateDraftPr, validateWorktreePath } from '../workflow'

describe('workflow safety boundaries', () => {
  it('parses git worktree records across Windows and POSIX paths', () => {
    const records = parseWorktreePorcelain('worktree C:\\repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /tmp/agent\nHEAD def\ndetached\n')
    expect(records).toEqual([{ path: 'C:\\repo', head: 'abc', branch: 'main' }, { path: '/tmp/agent', head: 'def', detached: true }])
  })

  it('keeps managed worktrees below the repository and rejects traversal', () => {
    const target = defaultWorktreePath('C:/repo', 'feature/ui')
    expect(target).toContain('.pit-agent-worktrees')
    expect(() => validateWorktreePath('C:/repo', 'C:/repo/../outside')).toThrow('inside')
    expect(() => validateBranchName('../outside')).toThrow('Invalid branch')
  })

  it('blocks default-branch heads and empty PR titles', () => {
    expect(() => validateDraftPr({ repoPath: 'C:/repo', branch: 'main', base: 'main', title: 'x', body: '' })).toThrow()
    expect(() => validateDraftPr({ repoPath: 'C:/repo', branch: 'feature/x', base: 'main', title: '', body: '' })).toThrow('title')
  })
})
