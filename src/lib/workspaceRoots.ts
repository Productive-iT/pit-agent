/**
 * Shared workspace root model for multi-root workspaces (#92).
 * Pure helpers only; used by the main process and the renderer.
 */

export type WorkspaceRootInfo = {
  id: string
  path: string
  name: string
  /** False when the folder is missing on disk; the guard refuses it until it exists again. */
  available?: boolean
}

export type WorkspaceInfo = {
  id: string
  roots: WorkspaceRootInfo[]
  primaryRootId: string
}

function normalizeForCompare(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function workspaceRootName(rootPath: string): string {
  const trimmed = String(rootPath || '').replace(/[\\/]+$/, '')
  const base = trimmed.split(/[\\/]/).filter(Boolean).pop() || ''
  return base || trimmed || String(rootPath || '')
}

export function fileBaseName(filePath: string): string {
  return String(filePath || '').split(/[\\/]/).pop() || ''
}

/** True when filePath is inside (or equal to) rootPath, case-insensitive with separator safety. */
export function isFileInRoot(filePath: string, rootPath: string): boolean {
  const file = normalizeForCompare(filePath)
  const root = normalizeForCompare(rootPath)
  return file === root || file.startsWith(`${root}/`)
}

/** Base names that appear in more than one path (e.g. two open tabs in different roots). */
export function duplicateBaseNames(paths: string[]): Set<string> {
  const owners = new Map<string, Set<string>>()
  for (const path of paths) {
    const base = fileBaseName(path).toLowerCase()
    if (!base) continue
    const key = normalizeForCompare(path)
    if (!owners.has(base)) owners.set(base, new Set())
    owners.get(base)!.add(key)
  }
  const duplicates = new Set<string>()
  for (const [base, set] of owners) if (set.size > 1) duplicates.add(base)
  return duplicates
}

/** Root name badge for an editor tab when the same file name exists in another open tab/root. */
export function rootBadgeForPath(
  filePath: string,
  roots: WorkspaceRootInfo[],
  knownPaths: string[],
): string | null {
  if (!Array.isArray(roots) || roots.length < 2) return null
  const root = roots.find((item) => isFileInRoot(filePath, item.path))
  if (!root) return null
  const base = fileBaseName(filePath).toLowerCase()
  if (!base) return null
  const duplicates = duplicateBaseNames([filePath, ...knownPaths])
  return duplicates.has(base) ? root.name : null
}
