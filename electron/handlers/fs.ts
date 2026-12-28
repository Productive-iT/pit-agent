/**
 * @author Virender Dhiman
 * @year 2025
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * File System IPC Handlers
 * Operations: open, read, write, create, delete, rename, walk directories
 * Every path is resolved through the multi-root workspace guard (#92).
 */
import { ipcMain, dialog, BrowserWindow } from 'electron'
import path from 'path'
import fs from 'fs'
import type { Dirent } from 'fs'
import os from 'os'
import { createHash, randomUUID } from 'crypto'
import { assertInWorkspace, workspaceGuardErrorPayload } from '../lib/workspaceGuard'
import { resolveInWorkspace, type WorkspaceRootLike } from '../lib/multiRoot'
import { notifySemanticIndexFilesChanged } from '../semanticIndex'

function normalizedPath(value: string): string {
  return path.resolve(value).replace(/\\/g, '/').replace(/\/$/, '').toLocaleLowerCase()
}

function isProtectedContextPath(filePath: string): boolean {
  const normalized = normalizedPath(filePath)
  const name = path.basename(filePath).toLocaleLowerCase()
  return normalized === 'd:/pit' || normalized.startsWith('d:/pit/') || name.startsWith('.env') || name.includes('key') || name.endsWith('.pem')
}

function mutationRoots(
  getWorkspacePath: () => string | null | undefined,
  getWorkspaceRoots?: () => WorkspaceRootLike[],
): string[] {
  const multi = (getWorkspaceRoots?.() || [])
    .map((root) => (typeof root === 'string' ? root : root?.path))
    .filter((root): root is string => typeof root === 'string' && Boolean(root.trim()))
  if (multi.length) return multi
  const workspace = getWorkspacePath()
  return typeof workspace === 'string' && workspace.trim() ? [workspace] : []
}

async function guardMutation(
  getWorkspacePath: () => string | null | undefined,
  getWorkspaceRoots: (() => WorkspaceRootLike[]) | undefined,
  ...targets: string[]
): Promise<string[]> {
  const roots = mutationRoots(getWorkspacePath, getWorkspaceRoots)
  const resolved: string[] = []
  for (const target of targets) resolved.push(await assertInWorkspace(target, roots))
  return resolved
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.promises.lstat(target)
    return true
  } catch (err: any) {
    if (err?.code === 'ENOENT') return false
    throw err
  }
}

const activeCopyTemps = new Set<string>()
const copyTempPattern = /^\.pit-copy-(?:h([0-9a-f]+)-p(\d+)-)?(?:(\d+)-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const localHostToken = createHash('sha256').update(os.hostname() || 'unknown').digest('hex').slice(0, 12)
const FOREIGN_TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err: any) {
    return err?.code !== 'ESRCH'
  }
}

async function removeStaleCopyTemp(dir: string, name: string): Promise<void> {
  const match = copyTempPattern.exec(name)
  if (!match) return
  const target = path.join(dir, name)
  if (activeCopyTemps.has(normalizedPath(target))) return
  if (match[1] && match[1].toLowerCase() !== localHostToken) {
    let mtimeMs: number
    try {
      mtimeMs = (await fs.promises.lstat(target)).mtimeMs
    } catch {
      return
    }
    if (Date.now() - mtimeMs < FOREIGN_TEMP_MAX_AGE_MS) return
    await fs.promises.rm(target, { recursive: true, force: true }).catch(() => {})
    return
  }
  const ownerPid = match[2] ? Number(match[2]) : match[3] ? Number(match[3]) : null
  if (ownerPid && ownerPid !== process.pid && isProcessAlive(ownerPid)) return
  await fs.promises.rm(target, { recursive: true, force: true }).catch(() => {})
}

/** Remove stale cross-drive copy temp entries left in a destination folder by a crashed process. Entries owned by another live process or host are kept. */
async function cleanupStaleCopyTemps(dir: string): Promise<void> {
  let entries: string[]
  try {
    entries = await fs.promises.readdir(dir)
  } catch {
    return
  }
  await Promise.all(entries.map((name) => removeStaleCopyTemp(dir, name)))
}

/** Scan every workspace folder on startup for leftover cross-drive copy temp entries. Symlinks are not followed. */
async function cleanupWorkspaceCopyTemps(roots: readonly string[]): Promise<void> {
  const stack = roots.map((root) => path.resolve(root))
  const visited = new Set<string>()
  while (stack.length) {
    const dir = stack.pop()!
    const key = normalizedPath(dir)
    if (visited.has(key)) continue
    visited.add(key)
    let entries: Dirent[]
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (copyTempPattern.test(entry.name)) {
        await removeStaleCopyTemp(dir, entry.name)
      } else if (entry.isDirectory() && !entry.isSymbolicLink() && entry.name !== '.git' && entry.name !== 'node_modules') {
        stack.push(path.join(dir, entry.name))
      }
    }
  }
}

/** Copy a file or folder to another drive through a temporary sibling, then rename it into place and delete the source. A failed copy removes only the temporary path. */
async function copyAcrossDrives(from: string, to: string, isDirectory: boolean): Promise<void> {
  const dir = path.dirname(to)
  await cleanupStaleCopyTemps(dir)
  if (isDirectory && await pathExists(to)) {
    throw Object.assign(new Error(`EEXIST: destination already exists: ${to}`), { code: 'EEXIST' })
  }
  const temp = path.join(dir, `.pit-copy-h${localHostToken}-p${process.pid}-${randomUUID()}`)
  const tempKey = normalizedPath(temp)
  activeCopyTemps.add(tempKey)
  try {
    if (isDirectory) await fs.promises.cp(from, temp, { recursive: true, preserveTimestamps: true })
    else await fs.promises.cp(from, temp, { preserveTimestamps: true })
    if (isDirectory && await pathExists(to)) {
      throw Object.assign(new Error(`EEXIST: destination already exists: ${to}`), { code: 'EEXIST' })
    }
    await fs.promises.rename(temp, to)
  } catch (err) {
    await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {})
    throw err
  } finally {
    activeCopyTemps.delete(tempKey)
  }
  await fs.promises.rm(from, { recursive: true, force: true })
}

/** Rename within a drive, or copy and delete files, folders and symlinks across drives (#92). */
async function renamePath(from: string, to: string): Promise<void> {
  try {
    await fs.promises.rename(from, to)
  } catch (err: any) {
    if (err?.code !== 'EXDEV') throw err
    const stat = await fs.promises.lstat(from)
    if (stat.isSymbolicLink()) {
      await fs.promises.cp(from, to, { recursive: true, verbatimSymlinks: true })
      await fs.promises.unlink(from)
      return
    }
    await copyAcrossDrives(from, to, stat.isDirectory())
  }
}

function mutationFailure(error: unknown): { error: string; code?: string } {
  const guarded = workspaceGuardErrorPayload(error)
  if (guarded) return guarded
  return { error: error instanceof Error ? error.message : String(error) }
}

export function registerFsHandlers(
  getMainWindow: () => BrowserWindow | null,
  getWorkspacePath: () => string | null | undefined = () => null,
  onWorkspaceChosen?: (workspacePath: string) => void | Promise<void>,
  getWorkspaceRoots?: () => WorkspaceRootLike[],
) {
  ipcMain.handle('fs:openDirectory', async () => {
    const result = await dialog.showOpenDialog(getMainWindow()!, {
      properties: ['openDirectory'],
    })
    if (result.canceled) return null
    const chosen = result.filePaths[0]
    if (chosen) await onWorkspaceChosen?.(chosen)
    return chosen
  })

  ipcMain.handle('fs:pickContext', async (_event, workspacePath: string) => {
    if (!workspacePath || isProtectedContextPath(workspacePath)) return { error: 'Open a safe workspace before attaching context.' }
    const roots = mutationRoots(getWorkspacePath, getWorkspaceRoots)
    if (roots.length === 0) return { error: 'Open a folder before attaching context.' }
    const result = await dialog.showOpenDialog(getMainWindow()!, {
      defaultPath: workspacePath,
      properties: ['openFile', 'openDirectory', 'multiSelections'],
    })
    if (result.canceled) return []
    const allowed: string[] = []
    for (const filePath of result.filePaths) {
      if (isProtectedContextPath(filePath)) continue
      const hit = await resolveInWorkspace(filePath, roots)
      if ('root' in hit) allowed.push(filePath)
    }
    return allowed
  })

  ipcMain.handle('fs:readDirectory', async (_event, dirPath: string) => {
    try {
      const [target] = await guardMutation(getWorkspacePath, getWorkspaceRoots, dirPath)
      const entries = await fs.promises.readdir(target, { withFileTypes: true })
      const filtered = entries.filter((e) => !e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== 'dist' && e.name !== '__pycache__' && e.name !== '.git')
      const mapped = await Promise.all(filtered.map(async (e) => {
        const fullPath = path.join(target, e.name)
        let isSymlink = typeof e.isSymbolicLink === 'function' ? e.isSymbolicLink() : false
        if (!isSymlink) {
          try {
            isSymlink = (await fs.promises.lstat(fullPath)).isSymbolicLink()
          } catch {
            isSymlink = false
          }
        }
        let isDirectory = e.isDirectory()
        if (isSymlink) {
          try {
            isDirectory = (await fs.promises.stat(fullPath)).isDirectory()
          } catch {
            isDirectory = false
          }
        }
        return { name: e.name, isDirectory, isSymlink, path: fullPath }
      }))
      return mapped.sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
        return a.name.localeCompare(b.name)
      })
    } catch (err: any) {
      return mutationFailure(err)
    }
  })

  ipcMain.handle('fs:readFile', async (_event, filePath: string) => {
    try {
      const [target] = await guardMutation(getWorkspacePath, getWorkspaceRoots, filePath)
      const stat = await fs.promises.stat(target)
      if (stat.size > 4 * 1024 * 1024) {
        return { error: 'File too large (>4MB)' }
      }
      const content = await fs.promises.readFile(target, 'utf-8')
      return { content, path: filePath }
    } catch (err: any) {
      return mutationFailure(err)
    }
  })

  ipcMain.handle('fs:writeFile', async (_event, filePath: string, content: string) => {
    try {
      const [target] = await guardMutation(getWorkspacePath, getWorkspaceRoots, filePath)
      await fs.promises.writeFile(target, content, 'utf-8')
      notifySemanticIndexFilesChanged([target])
      return { success: true }
    } catch (err: any) {
      return mutationFailure(err)
    }
  })

  ipcMain.handle('fs:getParentPath', async (_event, dirPath: string) => {
    try {
      const [target] = await guardMutation(getWorkspacePath, getWorkspaceRoots, dirPath)
      return path.dirname(target)
    } catch (err: any) {
      return mutationFailure(err)
    }
  })

  ipcMain.handle('fs:createFile', async (_event, filePath: string) => {
    try {
      const [target] = await guardMutation(getWorkspacePath, getWorkspaceRoots, filePath)
      await fs.promises.writeFile(target, '', 'utf-8')
      notifySemanticIndexFilesChanged([target])
      return { success: true }
    } catch (err: any) {
      return mutationFailure(err)
    }
  })

  ipcMain.handle('fs:createDirectory', async (_event, dirPath: string) => {
    try {
      const [target] = await guardMutation(getWorkspacePath, getWorkspaceRoots, dirPath)
      await fs.promises.mkdir(target, { recursive: true })
      return { success: true }
    } catch (err: any) {
      return mutationFailure(err)
    }
  })

  ipcMain.handle('fs:deleteFile', async (_event, filePath: string) => {
    try {
      const [target] = await guardMutation(getWorkspacePath, getWorkspaceRoots, filePath)
      await fs.promises.unlink(target)
      notifySemanticIndexFilesChanged([target])
      return { success: true }
    } catch (err: any) {
      return mutationFailure(err)
    }
  })

  ipcMain.handle('fs:rename', async (_event, oldPath: string, newPath: string) => {
    try {
      const [from, to] = await guardMutation(getWorkspacePath, getWorkspaceRoots, oldPath, newPath)
      await renamePath(from, to)
      notifySemanticIndexFilesChanged([from, to])
      return { success: true }
    } catch (err: any) {
      return mutationFailure(err)
    }
  })

  ipcMain.handle('fs:walkDirectory', async (_event, dirPath: string) => {
    try {
      const [rootDir] = await guardMutation(getWorkspacePath, getWorkspaceRoots, dirPath)
      const results: { name: string; path: string; isDirectory: boolean }[] = []
      async function walk(dir: string, depth: number) {
        if (depth > 8) return
        try {
          const entries = await fs.promises.readdir(dir, { withFileTypes: true })
          for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') continue
            const fullPath = path.join(dir, entry.name)
            results.push({ name: entry.name, path: fullPath, isDirectory: entry.isDirectory() })
            if (entry.isDirectory()) await walk(fullPath, depth + 1)
          }
        } catch {}
      }
      await walk(rootDir, 0)
      return results
    } catch (err: any) {
      return mutationFailure(err)
    }
  })

  void cleanupWorkspaceCopyTemps(mutationRoots(getWorkspacePath, getWorkspaceRoots)).catch(() => {})
}
