/**
 * Per-tab editor buffer helpers. Dirty is version-id based, not string compare.
 */

export type EditorTabState = {
  content: string
  savedVersionId: number
  currentVersionId: number
}

export type DirtyFileSnapshot = { path: string; content: string }

export function isTabDirty(tab: EditorTabState | undefined): boolean {
  return !!tab && tab.currentVersionId !== tab.savedVersionId
}

export function createCleanTab(content: string): EditorTabState {
  return { content, savedVersionId: 0, currentVersionId: 0 }
}

export function applyEditToTab(tab: EditorTabState, content: string): EditorTabState {
  if (tab.content === content) return tab
  return { ...tab, content, currentVersionId: tab.currentVersionId + 1 }
}

export function markTabSaved(tab: EditorTabState, content = tab.content): EditorTabState {
  const nextVersion = tab.currentVersionId
  return { content, savedVersionId: nextVersion, currentVersionId: nextVersion }
}

export function markTabDirty(tab: EditorTabState): EditorTabState {
  if (isTabDirty(tab)) return tab
  return { ...tab, currentVersionId: tab.currentVersionId + 1 }
}

export function collectDirtyFiles(tabs: Record<string, EditorTabState>): DirtyFileSnapshot[] {
  return Object.entries(tabs)
    .filter(([, tab]) => isTabDirty(tab))
    .map(([path, tab]) => ({ path, content: tab.content }))
}

export function anyTabDirty(tabs: Record<string, EditorTabState>): boolean {
  return Object.values(tabs).some(isTabDirty)
}
