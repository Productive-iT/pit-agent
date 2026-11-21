export function initialSharedStateReady(isIdeWindow: boolean, snapshot: unknown): boolean {
  return snapshot !== null && snapshot !== undefined || !isIdeWindow
}

function sameWorkspace(a: string, b: string): boolean {
  if (!a || !b) return !a && !b
  return a.replace(/[\\/]+$/, '').toLocaleLowerCase() === b.replace(/[\\/]+$/, '').toLocaleLowerCase()
}

/**
 * Accept shared-state updates. Non-empty workspacePath changes must be trusted
 * by the main-process registry (openDirectory or recent-workspace entry).
 */
export function shouldAcceptSharedStateUpdate(
  senderRole: 'main' | 'ide',
  currentWorkspace: string,
  nextWorkspace: string,
  isTrustedWorkspace: (workspace: string) => boolean = () => true,
): boolean {
  if (!nextWorkspace && (senderRole === 'ide' || currentWorkspace)) return false
  if (nextWorkspace && !sameWorkspace(currentWorkspace, nextWorkspace) && !isTrustedWorkspace(nextWorkspace)) return false
  return true
}
