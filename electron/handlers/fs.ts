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
import type { MoveProgress } from '../../src/lib/moveProgress'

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

const qaReplaceDialogQueue = process.env.VD_AGENT_QA_DIALOGS === '1'
  ? (process.env.VD_AGENT_QA_REPLACE_SEQUENCE || '').split(',').map((choice) => choice.trim())
  : []
const activeCopyTemps = new Set<string>()
type RenameOperation = { controller: AbortController; cancellable: boolean }
const renameOperations = new Map<string, RenameOperation>()
const copyTempPattern = /^\.pit-copy-(?:h([0-9a-f]+)-p(\d+)-)?(?:(\d+)-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const localHostToken = createHash('sha256').update(os.hostname() || 'unknown').digest('hex').slice(0, 12)
const FOREIGN_TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000
const COPY_CHUNK_SIZE = 256 * 1024

type CopyProgressReporter = (update: Partial<MoveProgress>, force?: boolean) => void

type CopyContext = {
  signal?: AbortSignal
  report: CopyProgressReporter
  confirmReplace?: (destination: string, kind: 'file' | 'folder') => Promise<boolean>
}

type CopyTreeEntry = {
  source: string
  relative: string
  kind: 'directory' | 'file' | 'symlink'
  stat: fs.Stats
}

function cancelledMoveError(): Error {
  return Object.assign(new Error('Move cancelled.'), { code: 'ABORT_ERR' })
}

function throwIfMoveCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw cancelledMoveError()
}

async function scanCopyTree(
  root: string,
  ctx: CopyContext,
  onScanned: (filesFound: number) => void,
): Promise<{ entries: CopyTreeEntry[]; totalBytes: number; totalFiles: number }> {
  const entries: CopyTreeEntry[] = []
  const stack: Array<{ source: string; relative: string }> = [{ source: root, relative: '' }]
  let totalBytes = 0
  let totalFiles = 0
  while (stack.length) {
    throwIfMoveCancelled(ctx.signal)
    const current = stack.pop()!
    const stat = await fs.promises.lstat(current.source)
    if (current.relative === '') {
      if (!stat.isDirectory()) throw new Error(`Not a directory: ${current.source}`)
      entries.push({ source: current.source, relative: '', kind: 'directory', stat })
    }
    const children = await fs.promises.readdir(current.source, { withFileTypes: true })
    children.sort((left, right) => left.name.localeCompare(right.name))
    for (const child of children) {
      throwIfMoveCancelled(ctx.signal)
      const childSource = path.join(current.source, child.name)
      const relative = current.relative ? path.join(current.relative, child.name) : child.name
      const childStat = await fs.promises.lstat(childSource)
      if (childStat.isSymbolicLink()) {
        entries.push({ source: childSource, relative, kind: 'symlink', stat: childStat })
        totalFiles += 1
      } else if (childStat.isDirectory()) {
        entries.push({ source: childSource, relative, kind: 'directory', stat: childStat })
        stack.push({ source: childSource, relative })
      } else if (childStat.isFile()) {
        entries.push({ source: childSource, relative, kind: 'file', stat: childStat })
        totalFiles += 1
        totalBytes += childStat.size
      } else {
        throw new Error(`Unsupported file type: ${childSource}`)
      }
      onScanned(totalFiles)
    }
  }
  return { entries, totalBytes, totalFiles }
}

async function copyFileWithProgress(
  source: string,
  dest: string,
  stat: fs.Stats,
  ctx: CopyContext,
  counters: { bytesCopied: number; filesCopied: number },
): Promise<void> {
  const sourceHandle = await fs.promises.open(source, 'r')
  let destHandle: Awaited<ReturnType<typeof fs.promises.open>> | null = null
  try {
    throwIfMoveCancelled(ctx.signal)
    destHandle = await fs.promises.open(dest, 'w')
    const buffer = Buffer.allocUnsafe(Math.min(COPY_CHUNK_SIZE, Math.max(1, stat.size)))
    let position = 0
    while (position < stat.size) {
      throwIfMoveCancelled(ctx.signal)
      const { bytesRead } = await sourceHandle.read(buffer, 0, Math.min(buffer.length, stat.size - position), position)
      if (bytesRead <= 0) break
      let written = 0
      while (written < bytesRead) {
        throwIfMoveCancelled(ctx.signal)
        const { bytesWritten } = await destHandle.write(buffer, written, bytesRead - written, position + written)
        if (bytesWritten <= 0) throw new Error(`Failed to write copy of ${source}`)
        written += bytesWritten
      }
      position += bytesRead
      counters.bytesCopied += bytesRead
      ctx.report({ bytesCopied: counters.bytesCopied, currentPath: source }, false)
    }
  } finally {
    await sourceHandle.close().catch(() => {})
    if (destHandle) await destHandle.close().catch(() => {})
  }
  await fs.promises.chmod(dest, stat.mode).catch(() => {})
  await fs.promises.utimes(dest, stat.atime, stat.mtime)
  counters.filesCopied += 1
  ctx.report({ filesCopied: counters.filesCopied, currentPath: source }, false)
}

async function copyDirectoryWithProgress(from: string, temp: string, ctx: CopyContext): Promise<void> {
  const { entries, totalBytes, totalFiles } = await scanCopyTree(from, ctx, (filesFound) => {
    ctx.report({ phase: 'scanning', filesCopied: filesFound })
  })
  throwIfMoveCancelled(ctx.signal)
  const counters = { bytesCopied: 0, filesCopied: 0 }
  ctx.report({ phase: 'copying', bytesCopied: 0, totalBytes, totalFiles, filesCopied: 0, currentPath: from }, true)
  for (const entry of entries) {
    throwIfMoveCancelled(ctx.signal)
    const dest = entry.relative ? path.join(temp, entry.relative) : temp
    if (entry.kind === 'directory') {
      await fs.promises.mkdir(dest, { mode: entry.stat.mode })
    } else if (entry.kind === 'file') {
      await copyFileWithProgress(entry.source, dest, entry.stat, ctx, counters)
    } else {
      const target = await fs.promises.readlink(entry.source)
      let type: string | undefined
      if (process.platform === 'win32') {
        try { type = (await fs.promises.stat(entry.source)).isDirectory() ? 'dir' : 'file' } catch { type = 'file' }
      }
      if (type) await fs.promises.symlink(target, dest, type)
      else await fs.promises.symlink(target, dest)
      counters.filesCopied += 1
      ctx.report({ filesCopied: counters.filesCopied, currentPath: entry.source }, false)
    }
  }
  for (const entry of [...entries].reverse()) {
    throwIfMoveCancelled(ctx.signal)
    if (entry.kind !== 'directory') continue
    const dest = entry.relative ? path.join(temp, entry.relative) : temp
    await fs.promises.chmod(dest, entry.stat.mode).catch(() => {})
    await fs.promises.utimes(dest, entry.stat.atime, entry.stat.mtime)
  }
  ctx.report({ phase: 'copying', bytesCopied: counters.bytesCopied, totalBytes, filesCopied: counters.filesCopied, totalFiles, currentPath: undefined }, true)
}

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

/** Copy a file or folder to another drive in chunks through a temporary sibling, then rename it into place and delete the source. Cancellation or failure removes only the temporary path. */
async function copyAcrossDrives(from: string, to: string, isDirectory: boolean, ctx: CopyContext): Promise<void> {
  const dir = path.dirname(to)
  throwIfMoveCancelled(ctx.signal)
  await cleanupStaleCopyTemps(dir)
  throwIfMoveCancelled(ctx.signal)
  let replaceFolder = false
  if (isDirectory && await pathExists(to)) {
    throwIfMoveCancelled(ctx.signal)
    if (!ctx.confirmReplace) {
      throw Object.assign(new Error(`EEXIST: destination already exists: ${to}`), { code: 'EEXIST' })
    }
    if (!(await ctx.confirmReplace(to, 'folder'))) throw cancelledMoveError()
    replaceFolder = true
  }
  const temp = path.join(dir, `.pit-copy-h${localHostToken}-p${process.pid}-${randomUUID()}`)
  const tempKey = normalizedPath(temp)
  activeCopyTemps.add(tempKey)
  try {
    if (isDirectory) {
      await copyDirectoryWithProgress(from, temp, ctx)
    } else {
      const stat = await fs.promises.lstat(from)
      const counters = { bytesCopied: 0, filesCopied: 0 }
      ctx.report({ phase: 'copying', bytesCopied: 0, totalBytes: stat.size, totalFiles: 1, filesCopied: 0, currentPath: from }, true)
      await copyFileWithProgress(from, temp, stat, ctx, counters)
      ctx.report({ phase: 'copying', bytesCopied: counters.bytesCopied, totalBytes: stat.size, totalFiles: 1, filesCopied: counters.filesCopied, currentPath: undefined }, true)
    }
    throwIfMoveCancelled(ctx.signal)
    ctx.report({ phase: 'finalizing', currentPath: undefined }, true)
    let backup: string | null = null
    if (isDirectory && await pathExists(to)) {
      if (!replaceFolder) {
        throw Object.assign(new Error(`EEXIST: destination already exists: ${to}`), { code: 'EEXIST' })
      }
      backup = path.join(dir, `.pit-replace-h${localHostToken}-p${process.pid}-${randomUUID()}`)
      await fs.promises.rename(to, backup)
    }
    try {
      await fs.promises.rename(temp, to)
    } catch (err) {
      if (backup) await fs.promises.rename(backup, to).catch(() => {})
      throw err
    }
    if (backup) await fs.promises.rm(backup, { recursive: true, force: true }).catch(() => {})
    ctx.report({ phase: 'deleting-source' }, true)
    await fs.promises.rm(from, { recursive: true, force: true })
  } catch (err) {
    await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {})
    throw err
  } finally {
    activeCopyTemps.delete(tempKey)
  }
}

/** Rename within a drive, or copy and delete files, folders and symlinks across drives (#92). */
async function renamePath(from: string, to: string, ctx: CopyContext): Promise<void> {
  throwIfMoveCancelled(ctx.signal)
  const stat = await fs.promises.lstat(from)
  if (stat.isFile() && ctx.confirmReplace) {
    const existingDestination = await fs.promises.lstat(to).catch(() => null)
    if (existingDestination?.isFile()) {
      throwIfMoveCancelled(ctx.signal)
      if (!(await ctx.confirmReplace(to, 'file'))) throw cancelledMoveError()
    }
  }
  throwIfMoveCancelled(ctx.signal)
  try {
    await fs.promises.rename(from, to)
  } catch (err: any) {
    if (err?.code !== 'EXDEV') throw err
    ctx.report({ phase: 'scanning', bytesCopied: 0, totalBytes: 0, filesCopied: 0, totalFiles: 0, currentPath: undefined }, true)
    if (stat.isSymbolicLink()) {
      throwIfMoveCancelled(ctx.signal)
      ctx.report({ phase: 'copying', bytesCopied: 0, totalBytes: 0, totalFiles: 1, filesCopied: 0, currentPath: from }, true)
      await fs.promises.cp(from, to, { recursive: true, verbatimSymlinks: true })
      try {
        throwIfMoveCancelled(ctx.signal)
      } catch (cancelErr) {
        await fs.promises.rm(to, { recursive: true, force: true }).catch(() => {})
        throw cancelErr
      }
      ctx.report({ phase: 'deleting-source' }, true)
      await fs.promises.unlink(from)
      return
    }
    await copyAcrossDrives(from, to, stat.isDirectory(), ctx)
  }
}

function mutationFailure(error: unknown): { error: string; code?: string } {
  const guarded = workspaceGuardErrorPayload(error)
  if (guarded) return guarded
  return { error: error instanceof Error ? error.message : String(error) }
}

function moveOperationId(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (value && typeof value === 'object' && typeof (value as { operationId?: unknown }).operationId === 'string') {
    const id = (value as { operationId: string }).operationId.trim()
    if (id) return id
  }
  return null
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

  ipcMain.handle('fs:rename', async (event: any, oldPath: string, newPath: string, operationArg?: unknown) => {
    const operationId = moveOperationId(operationArg) || `move-${Date.now()}-${randomUUID()}`
    const controller = new AbortController()
    const operation: RenameOperation = { controller, cancellable: true }
    renameOperations.get(operationId)?.controller.abort()
    renameOperations.set(operationId, operation)
    const progress: MoveProgress = {
      operationId, from: oldPath, to: newPath, phase: 'scanning',
      bytesCopied: 0, totalBytes: 0, filesCopied: 0, totalFiles: 0,
    }
    const sendProgress = (payload: MoveProgress) => {
      const sender = event?.sender
      if (sender && typeof sender.send === 'function' && (typeof sender.isDestroyed !== 'function' || !sender.isDestroyed())) {
        try {
          sender.send('fs:renameProgress', payload)
          return
        } catch { /* fall back to the main window */ }
      }
      try {
        const win = getMainWindow()
        if (win && !win.isDestroyed()) win.webContents.send('fs:renameProgress', payload)
      } catch { /* progress must never stop a move */ }
    }
    let lastProgressAt = 0
    let sentFirstBytes = false
    let reported = false
    const report: CopyProgressReporter = (update, force = false) => {
      // Once the destination is about to be committed, cancel is no longer accepted.
      if (update.phase === 'finalizing' || update.phase === 'deleting-source' || update.phase === 'done' || update.phase === 'cancelled' || update.phase === 'error') {
        operation.cancellable = false
      }
      const firstBytes = progress.phase === 'copying' && !sentFirstBytes && typeof update.bytesCopied === 'number' && update.bytesCopied > 0
      Object.assign(progress, update)
      const now = Date.now()
      if (!force && !firstBytes && now - lastProgressAt < 100) return
      if (progress.phase === 'copying' && progress.bytesCopied > 0) sentFirstBytes = true
      lastProgressAt = now
      reported = true
      sendProgress({ ...progress })
    }
    try {
      const [from, to] = await guardMutation(getWorkspacePath, getWorkspaceRoots, oldPath, newPath)
      progress.from = from
      progress.to = to
      const confirmReplace = async (destination: string, kind: 'file' | 'folder'): Promise<boolean> => {
        const qaChoice = qaReplaceDialogQueue.shift()
        if (qaChoice) return qaChoice === 'replace'
        const senderWindow = event?.sender ? BrowserWindow.fromWebContents?.(event.sender) : null
        const parent = [senderWindow, getMainWindow()].find((win) => win && !win.isDestroyed()) || null
        const options = {
          type: 'warning' as const,
          title: kind === 'folder' ? 'Replace folder?' : 'Replace file?',
          message: `${path.basename(destination)} already exists in the destination folder.`,
          detail: kind === 'folder'
            ? 'Moving this folder replaces the existing folder and all its contents. The source folder is removed after the copy.'
            : 'Moving this file replaces the existing file. The source file is removed after the copy.',
          buttons: ['Replace', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        }
        const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
        return result.response === 0
      }
      await renamePath(from, to, { signal: controller.signal, report, confirmReplace })
      notifySemanticIndexFilesChanged([from, to])
      if (reported) report({ phase: 'done', currentPath: undefined }, true)
      return { success: true }
    } catch (err: any) {
      if (controller.signal.aborted || err?.code === 'ABORT_ERR') {
        report({ phase: 'cancelled', currentPath: undefined, error: undefined }, true)
        return { error: 'Move cancelled.', cancelled: true }
      }
      const failure = mutationFailure(err)
      report({ phase: 'error', currentPath: undefined, error: failure.error }, true)
      return failure
    } finally {
      if (renameOperations.get(operationId) === operation) renameOperations.delete(operationId)
    }
  })

  ipcMain.handle('fs:cancelRename', async (_event, operationId: unknown) => {
    if (typeof operationId !== 'string' || !operationId) return { success: false }
    const operation = renameOperations.get(operationId)
    if (!operation || !operation.cancellable) return { success: false }
    operation.cancellable = false
    operation.controller.abort()
    renameOperations.delete(operationId)
    return { success: true }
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
