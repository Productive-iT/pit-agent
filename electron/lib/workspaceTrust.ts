/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/** Pure helpers for workspace trust prompts and settings save refusals. */

export const UNTRUSTED_WORKSPACE_SAVE_ERROR =
  'Open that folder with Open folder before saving it as the workspace.'

export const WORKSPACE_TRUST_CANCEL_MESSAGE =
  'Workspace change cancelled. Open the folder with Open folder to trust it.'

function sameWorkspace(a: string, b: string): boolean {
  if (!a || !b) return !a && !b
  return a.replace(/[\\/]+$/, '').toLocaleLowerCase() === b.replace(/[\\/]+$/, '').toLocaleLowerCase()
}

/** Non-empty settings.workspacePath must already be trusted by the main-process registry. */
export function untrustedSettingsWorkspaceError(
  workspacePath: unknown,
  isTrusted: (workspace: string) => boolean,
): string | null {
  if (typeof workspacePath !== 'string' || !workspacePath.trim()) return null
  return isTrusted(workspacePath) ? null : UNTRUSTED_WORKSPACE_SAVE_ERROR
}

/** True when a shared-state workspace switch needs an Open folder confirmation. */
export function needsWorkspaceTrustPrompt(
  currentWorkspace: string,
  nextWorkspace: string,
  isTrusted: (workspace: string) => boolean,
): boolean {
  if (typeof nextWorkspace !== 'string' || !nextWorkspace.trim()) return false
  if (sameWorkspace(currentWorkspace, nextWorkspace)) return false
  return !isTrusted(nextWorkspace)
}
