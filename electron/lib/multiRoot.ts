/**
 * Multi-root workspace model and single path guard (#92).
 * One root behaves exactly like the legacy single-path workspace.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { WorkspaceInfo, WorkspaceRootInfo } from '../../src/lib/workspaceRoots'
import { workspaceRootName } from '../../src/lib/workspaceRoots'
export type { WorkspaceInfo, WorkspaceRootInfo } from '../../src/lib/workspaceRoots'

export const MAX_WORKSPACE_ROOTS = 10
export const WORKSPACE_SCHEMA_VERSION = 1

export type Workspace = WorkspaceInfo
export type WorkspaceRootLike = WorkspaceRootInfo | string
export type WorkspaceRecord = { schemaVersion: number; workspace: Workspace }

export type GuardCode = 'OUTSIDE_WORKSPACE' | 'NO_ROOTS' | 'AMBIGUOUS_ROOT'

export type ResolvedInWorkspace =
  | { root: WorkspaceRootInfo; rel: string }
  | { error: string; code: GuardCode }

export type ResolvedAgentPath =
  | { ok: true; root: WorkspaceRootInfo; rel: string; absolute: string }
  | { ok: false; error: string; code: GuardCode }

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin'

export function pathKey(value: string): string {
  const resolved = path.resolve(value).replace(/[\\/]+$/, '').replace(/\\/g, '/')
  return CASE_INSENSITIVE ? resolved.toLowerCase() : resolved
}

export function normalizeRootPath(value: string): string {
  const resolved = path.resolve(value)
  const parsed = path.parse(resolved)
  let out = resolved.length > parsed.root.length ? resolved.replace(/[\\/]+$/, '') : resolved
  if (process.platform === 'win32' && /^[a-z]:/.test(out)) out = out[0].toUpperCase() + out.slice(1)
  return out
}

export function isFilesystemRoot(value: string): boolean {
  const resolved = path.resolve(value)
  if (path.dirname(resolved) === resolved) return true
  if (/^[A-Za-z]:[\\/]?$/.test(resolved)) return true
  return resolved === '/' || resolved === '\\'
}

export function toRootModels(roots: WorkspaceRootLike[] | null | undefined): WorkspaceRootInfo[] {
  const out: WorkspaceRootInfo[] = []
  for (const [index, item] of (roots || []).entries()) {
    if (typeof item === 'string') {
      if (!item.trim()) continue
      const normalized = normalizeRootPath(item)
      out.push({ id: `root-${index + 1}`, path: normalized, name: workspaceRootName(normalized) })
    } else if (item && typeof item.path === 'string' && item.path.trim()) {
      const normalized = normalizeRootPath(item.path)
      out.push({ id: item.id || `root-${index + 1}`, path: normalized, name: item.name || workspaceRootName(normalized) })
    }
  }
  return out
}

export function rootPaths(roots: WorkspaceRootLike[] | null | undefined): string[] {
  return toRootModels(roots).map((root) => root.path)
}

export function workspaceIdFor(paths: string[]): string {
  const digest = crypto.createHash('sha256').update(paths.map(pathKey).sort().join('\n')).digest('hex')
  return `ws-${digest.slice(0, 12)}`
}

export function createWorkspaceFromPath(input: string): Workspace {
  const rootPath = normalizeRootPath(input)
  const root: WorkspaceRootInfo = { id: 'root-1', path: rootPath, name: workspaceRootName(rootPath) }
  return { id: workspaceIdFor([rootPath]), roots: [root], primaryRootId: root.id }
}

export function primaryRoot(workspace: Workspace | null, fallback?: string | null): WorkspaceRootInfo | null {
  if (!workspace) {
    if (fallback && fallback.trim()) {
      const normalized = normalizeRootPath(fallback)
      return { id: 'root-1', path: normalized, name: workspaceRootName(normalized) }
    }
    return null
  }
  return workspace.roots.find((root) => root.id === workspace.primaryRootId) || workspace.roots[0] || null
}

export async function canonicalRootPath(input: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const raw = String(input ?? '').trim()
  if (!raw) return { ok: false, error: 'A folder path is required.' }
  let real: string
  try {
    real = await fs.promises.realpath(path.resolve(raw))
  } catch {
    return { ok: false, error: `Folder does not exist: ${raw}` }
  }
  const stat = await fs.promises.stat(real).catch(() => null)
  if (!stat?.isDirectory()) return { ok: false, error: `Not a folder: ${raw}` }
  const normalized = normalizeRootPath(real)
  if (isFilesystemRoot(normalized)) {
    return { ok: false, error: `A drive or filesystem root cannot be added as a workspace root: ${normalized}` }
  }
  return { ok: true, path: normalized }
}

function isKeyInside(rootKey: string, targetKey: string): boolean {
  return targetKey === rootKey || targetKey.startsWith(`${rootKey}/`)
}

function nextRootId(workspace: Workspace): string {
  const used = new Set(workspace.roots.map((root) => root.id))
  for (let index = workspace.roots.length + 1; index < workspace.roots.length + 100; index++) {
    const candidate = `root-${index}`
    if (!used.has(candidate)) return candidate
  }
  return `root-${crypto.randomUUID().slice(0, 8)}`
}

export async function addRoot(
  workspace: Workspace,
  input: string,
): Promise<{ ok: true; workspace: Workspace; root: WorkspaceRootInfo } | { ok: false; error: string }> {
  if (workspace.roots.length >= MAX_WORKSPACE_ROOTS) {
    return { ok: false, error: `A workspace can have at most ${MAX_WORKSPACE_ROOTS} roots.` }
  }
  const canonical = await canonicalRootPath(input)
  if (!canonical.ok) return canonical
  const candidate = canonical.path
  const candidateKey = pathKey(candidate)
  for (const existing of workspace.roots) {
    const existingKey = pathKey(existing.path)
    if (candidateKey === existingKey) {
      return { ok: false, error: `This folder is already a workspace root: ${existing.name} (${existing.path})` }
    }
    if (isKeyInside(existingKey, candidateKey)) {
      return { ok: false, error: `${candidate} is inside existing root ${existing.name} (${existing.path}).` }
    }
    if (isKeyInside(candidateKey, existingKey)) {
      return { ok: false, error: `${candidate} contains existing root ${existing.name} (${existing.path}).` }
    }
  }
  const root: WorkspaceRootInfo = { id: nextRootId(workspace), path: candidate, name: workspaceRootName(candidate) }
  return {
    ok: true,
    workspace: { ...workspace, roots: [...workspace.roots, root], id: workspaceIdFor([...workspace.roots.map((r) => r.path), candidate]) },
    root,
  }
}

export function removeRoot(workspace: Workspace, rootId: string): { ok: true; workspace: Workspace } | { ok: false; error: string } {
  if (workspace.roots.length <= 1) return { ok: false, error: 'A workspace must keep at least one root.' }
  if (!workspace.roots.some((root) => root.id === rootId)) return { ok: false, error: 'Workspace root not found.' }
  const roots = workspace.roots.filter((root) => root.id !== rootId)
  const primaryRootId = workspace.primaryRootId === rootId ? roots[0].id : workspace.primaryRootId
  return { ok: true, workspace: { ...workspace, roots, primaryRootId, id: workspaceIdFor(roots.map((root) => root.path)) } }
}

/** Real path of target, resolving the nearest existing parent for not-yet-created paths. */
async function realResolve(target: string): Promise<string | null> {
  let cursor = path.resolve(target)
  const missing: string[] = []
  while (true) {
    try {
      const existing = await fs.promises.realpath(cursor)
      return path.resolve(existing, ...missing)
    } catch (err: any) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') return null
      const parent = path.dirname(cursor)
      if (parent === cursor) return null
      missing.unshift(path.basename(cursor))
      cursor = parent
    }
  }
}

function relativeInside(root: string, target: string): string | null {
  const rel = path.relative(root, target)
  if (rel === '') return ''
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null
  return rel.split(path.sep).join('/')
}

/**
 * Resolve one path against the active workspace roots (realpath aware).
 * Returns the owning root and the root-relative path, or an error.
 */
export async function resolveInWorkspace(
  target: string,
  roots: WorkspaceRootLike[] | WorkspaceRootInfo[] | null | undefined,
): Promise<ResolvedInWorkspace> {
  const list = toRootModels(roots as WorkspaceRootLike[])
  if (list.length === 0) return { error: 'Open a folder before accessing files.', code: 'NO_ROOTS' }
  if (typeof target !== 'string' || !target.trim()) {
    return { error: 'Blocked: path is outside the open workspace.', code: 'OUTSIDE_WORKSPACE' }
  }
  const resolved = path.resolve(target)
  const realTarget = await realResolve(resolved)
  if (!realTarget) return { error: 'Blocked: path is outside the open workspace.', code: 'OUTSIDE_WORKSPACE' }
  for (const root of list) {
    const resolvedRoot = path.resolve(root.path)
    const stat = await fs.promises.stat(resolvedRoot).catch(() => null)
    if (!stat?.isDirectory()) continue
    const realRoot = await fs.promises.realpath(resolvedRoot).catch(() => resolvedRoot)
    const rel = relativeInside(realRoot, realTarget)
    if (rel !== null) return { root, rel }
  }
  return { error: 'Blocked: path is outside the open workspace roots.', code: 'OUTSIDE_WORKSPACE' }
}

function sameRootName(left: string, right: string): boolean {
  return CASE_INSENSITIVE ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** True when the primary root has a top-level entry with this exact name. */
async function primaryHasTopLevelEntry(primaryPath: string, name: string): Promise<boolean> {
  try {
    const entries = await fs.promises.readdir(primaryPath)
    return entries.some((entry) => sameRootName(entry, name))
  } catch {
    return false
  }
}

/**
 * Resolve an agent-supplied path: absolute paths must sit in a root; relative paths
 * resolve against the primary root, or against "<rootName>/rel" when the first segment
 * names exactly one root. Ambiguous root names are rejected.
 */
export async function resolveAgentPath(
  input: string,
  roots: WorkspaceRootLike[] | WorkspaceRootInfo[],
  primaryRootId?: string,
): Promise<ResolvedAgentPath> {
  const list = toRootModels(roots as WorkspaceRootLike[])
  if (list.length === 0) return { ok: false, error: 'Open a folder before accessing files.', code: 'NO_ROOTS' }
  const raw = String(input ?? '').trim()
  if (!raw) return { ok: false, error: 'Blocked: path is outside the open workspace roots.', code: 'OUTSIDE_WORKSPACE' }

  if (path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('\\\\')) {
    const hit = await resolveInWorkspace(raw, list)
    if ('error' in hit) return { ok: false, error: hit.error, code: hit.code }
    return { ok: true, root: hit.root, rel: hit.rel, absolute: path.resolve(raw) }
  }

  const primary = list.find((root) => root.id === primaryRootId) || list[0]
  const segments = raw.replace(/\\/g, '/').split('/').filter((segment) => segment.length > 0)
  if (segments.length === 0 || segments[0] === '.' || segments[0] === '..') {
    const absolute = path.resolve(primary.path, raw)
    const hit = await resolveInWorkspace(absolute, list)
    if ('error' in hit) return { ok: false, error: hit.error, code: hit.code }
    return { ok: true, root: hit.root, rel: hit.rel, absolute }
  }

  const matches = list.filter((root) => sameRootName(root.name, segments[0]))
  if (matches.length > 1) {
    return {
      ok: false,
      error: `Ambiguous workspace root name "${segments[0]}" matches ${matches.length} roots. Use an absolute path.`,
      code: 'AMBIGUOUS_ROOT',
    }
  }
  if (matches.length === 1 && matches[0].id !== primary.id) {
    if (await primaryHasTopLevelEntry(primary.path, segments[0])) {
      return {
        ok: false,
        error: `Ambiguous path "${segments[0]}": it names workspace root "${matches[0].name}" and also exists in ${primary.name}. Use ${primary.name}/... for the entry in ${primary.name}, or an absolute path.`,
        code: 'AMBIGUOUS_ROOT',
      }
    }
  }
  const chosenRoot = matches.length === 1 ? matches[0] : primary
  const relRaw = matches.length === 1 ? segments.slice(1).join('/') : segments.join('/')
  const absolute = path.resolve(chosenRoot.path, relRaw || '.')
  const hit = await resolveInWorkspace(absolute, list)
  if ('error' in hit) return { ok: false, error: hit.error, code: hit.code }
  return { ok: true, root: hit.root, rel: hit.rel, absolute }
}

export type WorkspaceRecordParse =
  | { ok: true; workspace: Workspace }
  | { ok: false; error: string }

/** Re-validate stored roots with the same rules as addRoot; names the bad root in the error. */
export function validateStoredRoots(roots: WorkspaceRootInfo[]): { ok: true } | { ok: false; error: string } {
  if (roots.length > MAX_WORKSPACE_ROOTS) {
    const extra = roots[MAX_WORKSPACE_ROOTS]
    return { ok: false, error: `Invalid workspace root "${extra.path}": a workspace can have at most ${MAX_WORKSPACE_ROOTS} roots.` }
  }
  for (const [index, root] of roots.entries()) {
    if (isFilesystemRoot(root.path)) {
      return { ok: false, error: `Invalid workspace root "${root.path}": a drive or filesystem root cannot be a workspace root.` }
    }
    const rootKey = pathKey(root.path)
    for (const previous of roots.slice(0, index)) {
      const previousKey = pathKey(previous.path)
      if (rootKey === previousKey) {
        return { ok: false, error: `Invalid workspace root "${root.path}": duplicate of root "${previous.name}".` }
      }
      if (isKeyInside(previousKey, rootKey)) {
        return { ok: false, error: `Invalid workspace root "${root.path}": it is inside root "${previous.name}" (${previous.path}).` }
      }
      if (isKeyInside(rootKey, previousKey)) {
        return { ok: false, error: `Invalid workspace root "${root.path}": it contains root "${previous.name}" (${previous.path}).` }
      }
    }
  }
  return { ok: true }
}

export function parseWorkspaceRecordDetailed(raw: unknown): WorkspaceRecordParse {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'workspace.json is not a valid workspace record.' }
  const record = raw as Partial<WorkspaceRecord>
  if (record.schemaVersion !== WORKSPACE_SCHEMA_VERSION) {
    return { ok: false, error: `workspace.json has an unsupported schema version (${String(record.schemaVersion)}).` }
  }
  const workspace = record.workspace as Partial<Workspace> | undefined
  if (!workspace || typeof workspace.id !== 'string' || typeof workspace.primaryRootId !== 'string' || !Array.isArray(workspace.roots)) {
    return { ok: false, error: 'workspace.json has an invalid workspace record.' }
  }
  const roots: WorkspaceRootInfo[] = []
  for (const item of workspace.roots) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || typeof item.path !== 'string' || !item.path.trim()) {
      return { ok: false, error: 'workspace.json has an invalid workspace root entry.' }
    }
    const normalized = normalizeRootPath(item.path)
    roots.push({
      id: item.id,
      path: normalized,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : workspaceRootName(normalized),
    })
  }
  if (roots.length === 0) return { ok: false, error: 'workspace.json has no workspace roots.' }
  const validated = validateStoredRoots(roots)
  if (!validated.ok) return validated
  const ids = new Set(roots.map((root) => root.id))
  if (ids.size !== roots.length) return { ok: false, error: 'workspace.json has duplicate root ids.' }
  const primaryRootId = ids.has(workspace.primaryRootId) ? workspace.primaryRootId : roots[0].id
  return { ok: true, workspace: { id: workspace.id, roots, primaryRootId } }
}

export function parseWorkspaceRecord(raw: unknown): Workspace | null {
  const parsed = parseWorkspaceRecordDetailed(raw)
  return parsed.ok ? parsed.workspace : null
}

export function serializeWorkspace(workspace: Workspace): string {
  const record: WorkspaceRecord = {
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    workspace: {
      id: workspace.id,
      primaryRootId: workspace.primaryRootId,
      roots: workspace.roots.map((root) => ({ id: root.id, path: root.path, name: root.name })),
    },
  }
  return JSON.stringify(record, null, 2)
}
