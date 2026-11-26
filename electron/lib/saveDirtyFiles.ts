/**
 * Persist dirty editor buffers during window-close Save.
 * Uses the same assertInWorkspace gate as fs:writeFile (no sync bypass).
 */
import type { DirtyFileSnapshot } from '../../src/types'
import { workspaceGuardErrorPayload } from './workspaceGuard'

export type SaveDirtyResult =
  | { ok: true; saved: DirtyFileSnapshot[] }
  | { ok: false; path: string; error: string; saved: DirtyFileSnapshot[] }

export async function saveDirtyFileSnapshots(
  dirty: DirtyFileSnapshot[],
  workspacePath: string,
  assertInWorkspace: (target: string, roots: string[]) => Promise<string>,
  writeFile: (target: string, content: string, encoding: 'utf8') => Promise<void>,
): Promise<SaveDirtyResult> {
  if (!workspacePath || dirty.length === 0) return { ok: false, path: '', error: 'Nothing to save.', saved: [] }
  const saved: DirtyFileSnapshot[] = []
  for (const file of dirty) {
    try {
      const target = await assertInWorkspace(file.path, [workspacePath])
      await writeFile(target, file.content, 'utf8')
      saved.push(file)
    } catch (error) {
      const guarded = workspaceGuardErrorPayload(error)
      const message = guarded?.error || (error instanceof Error ? error.message : String(error))
      return { ok: false, path: file.path, error: message, saved }
    }
  }
  return { ok: true, saved }
}

/** Remaining dirty entries after a partial close-save. */
export function remainingDirtyAfterPartialSave(
  dirty: DirtyFileSnapshot[],
  saved: DirtyFileSnapshot[],
): DirtyFileSnapshot[] {
  const savedPaths = new Set(saved.map((entry) => entry.path))
  return dirty.filter((entry) => !savedPaths.has(entry.path))
}
