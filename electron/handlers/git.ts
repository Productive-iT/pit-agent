/**
 * @author Virender Dhiman
 * @year 2025
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Git IPC Handlers
 * Operations: status, diff, commit, push, pull, branch, stash, log, stage/unstage
 */
import { ipcMain } from 'electron'
import { simpleGit, SimpleGit } from 'simple-git'
import { spawn } from 'child_process'
import path from 'path'
import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { defaultWorktreePath, parseWorktreePorcelain, validateBranchName, validateDraftPr, validateWorktreePath } from '../workflow'

const execFileAsync = promisify(execFile)

/** Cache of SimpleGit instances per working directory */
const gitInstances: Map<string, SimpleGit> = new Map()

function getGit(dirPath: string): SimpleGit {
  if (!gitInstances.has(dirPath)) {
    gitInstances.set(dirPath, simpleGit(dirPath))
  }
  return gitInstances.get(dirPath)!
}

function applyPatch(repoPath: string, patch: string, opts: { reverse?: boolean; cached?: boolean } = {}) {
  return new Promise<{ success: boolean } | { error: string }>((resolve) => {
    const args = ['apply', '--whitespace=nowarn']
    if (opts.cached) args.push('--cached')
    if (opts.reverse) args.push('-R')
    const child = spawn('git', args, { cwd: repoPath, windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    child.on('error', (err) => resolve({ error: err.message }))
    child.on('close', (code) => {
      if (code === 0) resolve({ success: true })
      else resolve({ error: [stderr.trim(), stdout.trim(), `git apply exited with ${code}`].filter(Boolean).join('\n') })
    })
    child.stdin.end(patch)
  })
}

/** Shared diff reader for @-mention context (#89); reuses the same git instances as the git handlers. */
export async function gitDiffForMention(repoPath: string, scope: 'working' | 'staged' | 'file', filePath?: string): Promise<string | { error: string }> {
  try {
    const git = getGit(repoPath)
    if (scope === 'staged') return await git.diff(['--cached'])
    if (scope === 'file') return filePath ? await git.diff(['--', filePath]) : await git.diff()
    return await git.diff()
  } catch (err: any) {
    return { error: err?.message || 'Could not read the git diff.' }
  }
}

export function registerGitHandlers() {
  ipcMain.handle('git:status', async (_event, repoPath: string) => {
    try {
      const git = getGit(repoPath)
      const status = await git.status()
      return {
        branch: status.current,
        tracking: status.tracking,
        ahead: status.ahead,
        behind: status.behind,
        staged: status.staged,
        modified: status.modified,
        not_added: status.not_added,
        deleted: status.deleted,
        renamed: status.renamed,
        isClean: status.isClean(),
      }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:diff', async (_event, repoPath: string, filePath?: string) => {
    try {
      const git = getGit(repoPath)
      if (filePath) return await git.diff([filePath])
      return await git.diff()
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:diffStaged', async (_event, repoPath: string) => {
    try {
      const git = getGit(repoPath)
      return await git.diff(['--cached'])
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:applyPatch', async (_event, repoPath: string, patch: string, opts?: { reverse?: boolean; cached?: boolean }) => {
    try {
      if (!patch.trim()) return { error: 'Patch is empty' }
      return await applyPatch(repoPath, patch, opts || {})
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:commit', async (_event, repoPath: string, message: string) => {
    try {
      const git = getGit(repoPath)
      await git.add('.')
      const result = await git.commit(message)
      return { success: true, summary: result.summary }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:commitStaged', async (_event, repoPath: string, message: string) => {
    try {
      const git = getGit(repoPath)
      const result = await git.commit(message)
      return { success: true, summary: result.summary }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:push', async (_event, repoPath: string, branch?: string) => {
    try {
      const git = getGit(repoPath)
      const status = await git.status()
      await git.push('origin', branch || status.current!)
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:pull', async (_event, repoPath: string) => {
    try {
      const git = getGit(repoPath)
      const result = await git.pull()
      return { success: true, summary: result.summary }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:init', async (_event, repoPath: string) => {
    try {
      const git = getGit(repoPath)
      await git.init()
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:log', async (_event, repoPath: string, count: number = 20) => {
    try {
      const git = getGit(repoPath)
      const log = await git.log({ maxCount: count })
      return log.all.map((entry) => ({
        hash: entry.hash,
        date: entry.date,
        message: entry.message,
        author: entry.author_name,
      }))
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:fileLog', async (_event, repoPath: string, filePath: string, count: number = 20) => {
    try {
      const root = path.resolve(repoPath)
      const target = path.resolve(filePath)
      const relative = path.relative(root, target)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('File is outside the repository')
      const git = getGit(root)
      const log = await git.log({ maxCount: count, file: relative })
      return log.all.map((entry) => ({ hash: entry.hash, date: entry.date, message: entry.message, author: entry.author_name }))
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:isRepo', async (_event, dirPath: string) => {
    try {
      const git = getGit(dirPath)
      await git.status()
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('git:branches', async (_event, repoPath: string) => {
    try {
      const git = getGit(repoPath)
      const branches = await git.branchLocal()
      return { current: branches.current, branches: branches.all }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:createBranch', async (_event, repoPath: string, branchName: string) => {
    try {
      const git = getGit(repoPath)
      await git.checkoutLocalBranch(branchName)
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:switchBranch', async (_event, repoPath: string, branchName: string) => {
    try {
      const git = getGit(repoPath)
      await git.checkout(branchName)
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:deleteBranch', async (_event, repoPath: string, branchName: string) => {
    try {
      const git = getGit(repoPath)
      await git.deleteLocalBranch(branchName)
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:stash', async (_event, repoPath: string) => {
    try {
      const git = getGit(repoPath)
      const result = await git.stash()
      return { success: true, message: result }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:stashPop', async (_event, repoPath: string) => {
    try {
      const git = getGit(repoPath)
      await git.stash(['pop'])
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:stage', async (_event, repoPath: string, files: string[]) => {
    try {
      const git = getGit(repoPath)
      await git.add(files)
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:unstage', async (_event, repoPath: string, files: string[]) => {
    try {
      const git = getGit(repoPath)
      await git.reset(['HEAD', ...files])
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('git:worktrees', async (_event, repoPath: string) => {
    try {
      const text = await getGit(repoPath).raw(['worktree', 'list', '--porcelain'])
      return parseWorktreePorcelain(text)
    } catch (err: any) { return { error: err.message } }
  })

  ipcMain.handle('git:createWorktree', async (_event, repoPath: string, branch: string, startPoint?: string) => {
    try {
      const safeBranch = validateBranchName(branch)
      const target = defaultWorktreePath(repoPath, safeBranch)
      await fs.mkdir(path.dirname(target), { recursive: true })
      const git = getGit(repoPath)
      await git.raw(['worktree', 'add', '--no-checkout', target, '-b', safeBranch, startPoint || 'HEAD'])
      return { success: true, path: target, branch: safeBranch }
    } catch (err: any) { return { error: err.message } }
  })

  ipcMain.handle('git:removeWorktree', async (_event, repoPath: string, worktreePath: string) => {
    try {
      const target = validateWorktreePath(repoPath, worktreePath)
      if (path.resolve(target) === path.resolve(repoPath)) throw new Error('The main worktree cannot be removed')
      // This path is created and owned by the workflow manager. Git can see
      // its control file as untracked on Windows, so force applies only to
      // this managed worktree—not to the repository or user data.
      await getGit(repoPath).raw(['worktree', 'remove', '--force', target])
      return { success: true }
    } catch (err: any) { return { error: err.message } }
  })

  ipcMain.handle('git:createDraftPr', async (_event, request: { repoPath: string; branch: string; base: string; title: string; body: string }) => {
    try {
      validateDraftPr(request)
      const result = await execFileAsync('gh', ['pr', 'create', '--draft', '--head', request.branch, '--base', request.base, '--title', request.title, '--body', request.body], {
        cwd: request.repoPath,
        windowsHide: true,
        timeout: 60_000,
        maxBuffer: 256 * 1024,
      })
      return { success: true, url: String(result.stdout || '').trim() }
    } catch (err: any) {
      const detail = [err.stdout, err.stderr, err.message].filter(Boolean).join('\n').slice(0, 4000)
      return { error: detail || 'Draft PR creation failed' }
    }
  })
}
