/** Crash-safe, bounded pre-edit snapshots for files the agent is about to change. */
import fs from 'fs'
import path from 'path'
import { createHash, randomUUID } from 'crypto'
import { isPathInsideWorkspace } from './toolPolicy'
import { assertInWorkspace } from './lib/workspaceGuard'
import { resolveInWorkspace } from './lib/multiRoot'

export const CHECKPOINT_VERSION = 1
export const MAX_CHECKPOINT_FILE_BYTES = 2 * 1024 * 1024
export const MAX_CHECKPOINT_BYTES = 12 * 1024 * 1024
export const MAX_CHECKPOINTS_PER_SESSION = 20

export type CheckpointStatus = 'pending' | 'finalized'

export type CheckpointFile = {
  relativePath: string
  existed: boolean
  contentBase64?: string
  skipped?: string
  afterExisted?: boolean
  afterHash?: string
}

export type WorkspaceCheckpoint = {
  version: number
  id: string
  sessionId: string
  workspace: string
  /** Root id inside the multi-root workspace (#92) that owns the checkpointed files. */
  rootId?: string
  label: string
  createdAt: number
  status?: CheckpointStatus
  taskId?: string
  files: CheckpointFile[]
}

export type CheckpointSummary = {
  id: string
  sessionId: string
  workspace: string
  label: string
  createdAt: number
  status: CheckpointStatus
  taskId?: string
  files: string[]
  skipped: string[]
  bytes: number
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/

/** Monotonic timestamps keep newest-first ordering stable when edits happen in the same millisecond. */
let lastCreatedAt = 0
function nextCreatedAt(): number {
  const now = Date.now()
  lastCreatedAt = now > lastCreatedAt ? now : lastCreatedAt + 1
  return lastCreatedAt
}

function checkpointFile(baseDir: string, sessionId: string, id: string) {
  if (!SAFE_ID.test(sessionId) || !SAFE_ID.test(id)) throw new Error('Invalid checkpoint id')
  return path.join(baseDir, sessionId, `${id}.json`)
}

async function atomicWrite(target: string, content: string) {
  await fs.promises.mkdir(path.dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`
  await fs.promises.writeFile(tmp, content, 'utf-8')
  await fs.promises.rename(tmp, target)
}

async function fileHash(target: string): Promise<{ existed: boolean; hash?: string }> {
  try {
    const stat = await fs.promises.stat(target)
    if (!stat.isFile()) return { existed: true }
    const content = await fs.promises.readFile(target)
    return { existed: true, hash: createHash('sha256').update(content).digest('hex') }
  } catch (err: any) {
    if (err?.code === 'ENOENT') return { existed: false }
    throw err
  }
}

function sameWorkspace(left: string, right: string): boolean {
  const a = path.resolve(left)
  const b = path.resolve(right)
  if (a === b) return true
  return process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : false
}

/** Short user-facing label for a checkpoint: verb plus the relative path or file count. */
export function checkpointLabel(toolName: string, targets: string[], workspace: string): string {
  const relative = targets
    .map((target) => path.relative(workspace, target).replace(/\\/g, '/'))
    .filter((target) => target && !target.startsWith('..'))
  const verbs: Record<string, string> = {
    write_file: 'Write',
    create_file: 'Create',
    edit_file: 'Edit',
    delete_file: 'Delete',
    multi_file_edit: 'Edit',
    vscode_apply_edit: 'Apply editor edit to',
    spreadsheet_write: 'Write spreadsheet',
    archive_extract: 'Extract archive to',
  }
  const verb = verbs[toolName] || toolName
  if (toolName === 'multi_file_edit') return `${verb} ${relative.length} file${relative.length === 1 ? '' : 's'}`
  if (relative.length === 0) return verb
  const shown = relative.length === 1 ? relative[0] : `${relative[0]} and ${relative.length - 1} more`
  const label = `${verb} ${shown}`
  return label.length > 120 ? `${verb} ${path.basename(shown)}` : label
}

export function checkpointStatus(checkpoint: WorkspaceCheckpoint): CheckpointStatus {
  if (checkpoint.status === 'finalized' || checkpoint.status === 'pending') return checkpoint.status
  return checkpoint.files.every((file) => file.skipped || file.afterExisted !== undefined) ? 'finalized' : 'pending'
}

export function summarizeCheckpoint(checkpoint: WorkspaceCheckpoint): CheckpointSummary {
  return {
    id: checkpoint.id,
    sessionId: checkpoint.sessionId,
    workspace: checkpoint.workspace,
    label: checkpoint.label,
    createdAt: checkpoint.createdAt,
    status: checkpointStatus(checkpoint),
    taskId: checkpoint.taskId,
    files: checkpoint.files.map((file) => file.relativePath),
    skipped: checkpoint.files.filter((file) => file.skipped).map((file) => file.relativePath),
    bytes: checkpoint.files.reduce((sum, file) => (
      sum + (typeof file.contentBase64 === 'string' ? Buffer.byteLength(file.contentBase64, 'base64') : 0)
    ), 0),
  }
}

/** Evict the oldest checkpoints beyond the per-session cap. The newest checkpoint is never evicted. */
async function pruneCheckpoints(baseDir: string, sessionId: string, keepId: string) {
  const all = await listCheckpoints(baseDir, sessionId)
  const others = all.filter((checkpoint) => checkpoint.id !== keepId)
  const keepOthers = Math.max(0, MAX_CHECKPOINTS_PER_SESSION - (all.some((checkpoint) => checkpoint.id === keepId) ? 1 : 0))
  const stale = others.slice(keepOthers)
  await Promise.allSettled(stale.map((checkpoint) => (
    fs.promises.rm(checkpointFile(baseDir, sessionId, checkpoint.id), { force: true })
  )))
}

export async function createCheckpoint(
  baseDir: string,
  input: { sessionId: string; workspace: string; label: string; paths: string[]; taskId?: string; roots?: string[]; rootId?: string }
): Promise<WorkspaceCheckpoint | null> {
  if (!SAFE_ID.test(input.sessionId)) throw new Error('Invalid session id')
  const workspace = path.resolve(input.workspace)
  const roots = [...new Set([...(input.roots || []), workspace].map((root) => path.resolve(root)))]
  const candidates = [...new Set(input.paths.map((p) => path.resolve(p)).filter((p) => roots.some((root) => isPathInsideWorkspace(root, p))))]
  const targets: Array<{ target: string; root: string }> = []
  for (const target of candidates) {
    const hit = await resolveInWorkspace(target, roots)
    if ('root' in hit) targets.push({ target, root: hit.root.path })
  }
  if (targets.length === 0) return null
  const checkpointRoot = targets[0].root

  const files: CheckpointFile[] = []
  let total = 0
  for (const { target, root } of targets) {
    const relativePath = path.relative(root, target)
    try {
      const stat = await fs.promises.stat(target)
      if (!stat.isFile()) {
        files.push({ relativePath, existed: true, skipped: 'not a regular file' })
        continue
      }
      if (stat.size > MAX_CHECKPOINT_FILE_BYTES) {
        files.push({ relativePath, existed: true, skipped: 'file exceeds checkpoint size limit' })
        continue
      }
      if (total + stat.size > MAX_CHECKPOINT_BYTES) {
        files.push({ relativePath, existed: true, skipped: 'checkpoint size limit reached' })
        continue
      }
      const content = await fs.promises.readFile(target)
      total += content.length
      files.push({ relativePath, existed: true, contentBase64: content.toString('base64') })
    } catch (err: any) {
      if (err?.code === 'ENOENT') files.push({ relativePath, existed: false })
      else throw err
    }
  }

  const createdAt = nextCreatedAt()
  const checkpoint: WorkspaceCheckpoint = {
    version: CHECKPOINT_VERSION,
    id: `cp-${createdAt}-${Math.random().toString(36).slice(2, 8)}`,
    sessionId: input.sessionId,
    workspace: checkpointRoot,
    ...(input.rootId ? { rootId: input.rootId } : {}),
    label: input.label.slice(0, 160),
    createdAt,
    status: 'pending',
    taskId: typeof input.taskId === 'string' && input.taskId ? input.taskId.slice(0, 120) : undefined,
    files,
  }
  await atomicWrite(checkpointFile(baseDir, checkpoint.sessionId, checkpoint.id), JSON.stringify(checkpoint, null, 2))
  await pruneCheckpoints(baseDir, checkpoint.sessionId, checkpoint.id)
  return checkpoint
}

/** Record the exact post-agent state and mark the checkpoint finalized so undo never overwrites a later user edit. */
export async function finalizeCheckpoint(baseDir: string, checkpoint: WorkspaceCheckpoint): Promise<WorkspaceCheckpoint> {
  for (const file of checkpoint.files) {
    if (file.skipped) continue
    const state = await fileHash(path.resolve(checkpoint.workspace, file.relativePath))
    file.afterExisted = state.existed
    file.afterHash = state.hash
  }
  checkpoint.status = 'finalized'
  await atomicWrite(checkpointFile(baseDir, checkpoint.sessionId, checkpoint.id), JSON.stringify(checkpoint, null, 2))
  return checkpoint
}

/** Remove a pending checkpoint when the agent tool failed before it changed any file. */
export async function discardCheckpoint(baseDir: string, checkpoint: WorkspaceCheckpoint): Promise<void> {
  await fs.promises.rm(checkpointFile(baseDir, checkpoint.sessionId, checkpoint.id), { force: true })
}

export async function readCheckpoint(baseDir: string, sessionId: string, id: string): Promise<WorkspaceCheckpoint> {
  const raw = JSON.parse(await fs.promises.readFile(checkpointFile(baseDir, sessionId, id), 'utf-8'))
  if (!raw || raw.version !== CHECKPOINT_VERSION || raw.id !== id || raw.sessionId !== sessionId || !Array.isArray(raw.files)) {
    throw new Error('Checkpoint is invalid or unsupported')
  }
  return raw
}

export async function restoreCheckpoint(
  baseDir: string,
  sessionId: string,
  id: string,
  options: { workspace?: string | null; roots?: string[] } = {}
) {
  const checkpoint = await readCheckpoint(baseDir, sessionId, id)
  const checkpointWorkspace = path.resolve(checkpoint.workspace)
  // An active workspace is always required. Missing, null, or empty values never bypass the guard.
  const activeRoots = [...new Set([...(options.roots || []), options.workspace || ''].filter((root): root is string => typeof root === 'string' && Boolean(root.trim())).map((root) => path.resolve(root)))]
  if (activeRoots.length === 0) {
    throw new Error('Cannot restore: open a workspace first. Restores are limited to the active workspace.')
  }
  if (!activeRoots.some((root) => sameWorkspace(checkpointWorkspace, root))) {
    throw new Error(`Cannot restore: this checkpoint belongs to another workspace (${checkpointWorkspace}). Open that workspace first.`)
  }
  const roots = [checkpointWorkspace]
  if (checkpointStatus(checkpoint) !== 'finalized') {
    throw new Error('Cannot restore: this checkpoint was not finalized because the agent change did not finish.')
  }
  const restored: string[] = []
  const removed: string[] = []
  const skipped: string[] = []
  // Validate every tracked snapshot and path before changing anything. A user edit
  // after the agent run makes the checkpoint ambiguous, so undo is refused atomically.
  for (const file of checkpoint.files) {
    const target = path.resolve(checkpointWorkspace, file.relativePath)
    try {
      if (!isPathInsideWorkspace(checkpointWorkspace, target)) throw new Error('outside workspace')
      await assertInWorkspace(target, roots)
    } catch {
      throw new Error('Cannot restore: checkpoint path escaped the workspace.')
    }
    if (file.skipped) continue
    if (file.afterExisted === undefined || (file.afterExisted && !file.afterHash)) {
      throw new Error(`Cannot restore: ${file.relativePath} has no post-agent snapshot`)
    }
    const current = await fileHash(target)
    if (current.existed !== file.afterExisted || current.hash !== file.afterHash) {
      throw new Error(`Cannot restore: ${file.relativePath} changed after checkpoint. Save or revert your changes first.`)
    }
  }
  for (const file of checkpoint.files) {
    const target = path.resolve(checkpointWorkspace, file.relativePath)
    if (file.skipped) {
      skipped.push(file.relativePath)
      continue
    }
    if (file.existed) {
      if (typeof file.contentBase64 !== 'string') {
        skipped.push(file.relativePath)
        continue
      }
      await fs.promises.mkdir(path.dirname(target), { recursive: true })
      await fs.promises.writeFile(target, Buffer.from(file.contentBase64, 'base64'))
      restored.push(file.relativePath)
    } else {
      try {
        await fs.promises.unlink(target)
        removed.push(file.relativePath)
      } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err
      }
    }
  }
  return { checkpoint, restored, removed, skipped }
}

export async function listCheckpoints(baseDir: string, sessionId: string): Promise<WorkspaceCheckpoint[]> {
  if (!SAFE_ID.test(sessionId)) throw new Error('Invalid session id')
  const dir = path.join(baseDir, sessionId)
  let names: string[]
  try { names = await fs.promises.readdir(dir) } catch { return [] }
  const checkpoints: WorkspaceCheckpoint[] = []
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    try {
      checkpoints.push(await readCheckpoint(baseDir, sessionId, name.slice(0, -5)))
    } catch {}
  }
  return checkpoints.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
}

export async function listCheckpointSummaries(baseDir: string, sessionId: string): Promise<CheckpointSummary[]> {
  return (await listCheckpoints(baseDir, sessionId)).map(summarizeCheckpoint)
}
