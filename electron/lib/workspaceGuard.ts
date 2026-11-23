/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Renderer fs mutation gate. Reuses toolPolicy.resolvesInsideWorkspace so agent
 * tools and editor IPC share one symlink-aware containment check.
 */
import path from 'path'
import { resolvesInsideWorkspace } from '../toolPolicy'

export type WorkspaceGuardCode = 'FS_OUTSIDE_WORKSPACE' | 'FS_NO_WORKSPACE'

export class WorkspaceGuardError extends Error {
  readonly code: WorkspaceGuardCode

  constructor(code: WorkspaceGuardCode, message: string) {
    super(message)
    this.name = 'WorkspaceGuardError'
    this.code = code
  }
}

/** No app-owned userData paths are allow-listed for renderer fs mutations; those use dedicated IPC. */
export const FS_MUTATION_EXTRA_ROOTS: readonly string[] = []

/** Reject UNC shares and Win32 device/long-path prefixes before any resolve/realpath. */
export function isForbiddenPathForm(target: string): boolean {
  if (typeof target !== 'string' || !target.trim()) return true
  const raw = target.trim()
  // \\?\C:\..., \\.\pipe\..., //?/C:/..., //./...
  if (/^[\\/]{2}[?.][\\/]/.test(raw)) return true
  const asBackslash = raw.replace(/\//g, '\\')
  // UNC \\server\share (not a drive-relative path)
  if (/^\\\\[^?._\\]/.test(asBackslash)) return true
  if (/^\/\/[^?._/]/.test(raw)) return true
  return false
}

/**
 * Assert target resolves inside at least one workspace root (realpath of nearest
 * existing parent for not-yet-created paths). Case-insensitive on win32 via Node path.
 */
export async function assertInWorkspace(target: string, roots: string[]): Promise<string> {
  const allowed = [...roots, ...FS_MUTATION_EXTRA_ROOTS].filter((root) => typeof root === 'string' && root.trim())
  if (allowed.length === 0) {
    throw new WorkspaceGuardError('FS_NO_WORKSPACE', 'Open a folder before changing files.')
  }
  if (typeof target !== 'string' || !target.trim()) {
    throw new WorkspaceGuardError('FS_OUTSIDE_WORKSPACE', 'Blocked: path is outside the open workspace.')
  }
  if (isForbiddenPathForm(target) || isForbiddenPathForm(path.resolve(target))) {
    throw new WorkspaceGuardError('FS_OUTSIDE_WORKSPACE', 'Blocked: UNC and device paths are not allowed.')
  }

  for (const root of allowed) {
    if (isForbiddenPathForm(root)) continue
    if (await resolvesInsideWorkspace(root, target)) return path.resolve(target)
  }
  throw new WorkspaceGuardError('FS_OUTSIDE_WORKSPACE', 'Blocked: path is outside the open workspace.')
}

export function workspaceGuardErrorPayload(error: unknown): { error: string; code: WorkspaceGuardCode } | null {
  if (error instanceof WorkspaceGuardError) return { error: error.message, code: error.code }
  return null
}
