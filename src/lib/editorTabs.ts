/**
 * Per-tab editor buffer helpers.
 * Dirty prefers Monaco alternativeVersionId; falls back to content compare when no model.
 */

export type EditorTabState = {
  content: string
  /** Last content marked saved (content-compare fallback when no Monaco model). */
  savedContent: string
  savedVersionId: number
  currentVersionId: number
  /** Monaco getAlternativeVersionId() at last load/save; null until a model syncs. */
  savedAltVersionId: number | null
}

export type DirtyFileSnapshot = { path: string; content: string }

export function isTabDirty(tab: EditorTabState | undefined, altVersionId?: number | null): boolean {
  if (!tab) return false
  if (typeof altVersionId === 'number' && tab.savedAltVersionId != null) {
    return altVersionId !== tab.savedAltVersionId
  }
  if (tab.content !== tab.savedContent) return true
  return tab.currentVersionId !== tab.savedVersionId
}

export function createCleanTab(content: string, savedAltVersionId: number | null = null): EditorTabState {
  return {
    content,
    savedContent: content,
    savedVersionId: 0,
    currentVersionId: 0,
    savedAltVersionId,
  }
}

export function applyEditToTab(tab: EditorTabState, content: string): EditorTabState {
  if (tab.content === content) return tab
  // Content-compare fallback: restoring saved bytes clears the version bump (undo-to-clean).
  if (content === tab.savedContent) {
    return { ...tab, content, currentVersionId: tab.savedVersionId }
  }
  return { ...tab, content, currentVersionId: tab.currentVersionId + 1 }
}

export function markTabSaved(
  tab: EditorTabState,
  content = tab.content,
  savedAltVersionId: number | null = tab.savedAltVersionId,
): EditorTabState {
  const nextVersion = tab.currentVersionId
  return {
    content,
    savedContent: content,
    savedVersionId: nextVersion,
    currentVersionId: nextVersion,
    savedAltVersionId,
  }
}

export function markTabDirty(tab: EditorTabState): EditorTabState {
  if (isTabDirty(tab)) return tab
  return { ...tab, currentVersionId: tab.currentVersionId + 1 }
}

export function setSavedAltVersion(tab: EditorTabState, savedAltVersionId: number): EditorTabState {
  return { ...tab, savedAltVersionId }
}

export function collectDirtyFiles(
  tabs: Record<string, EditorTabState>,
  getAltVersionId?: (path: string) => number | null | undefined,
): DirtyFileSnapshot[] {
  return Object.entries(tabs)
    .filter(([path, tab]) => isTabDirty(tab, getAltVersionId?.(path)))
    .map(([path, tab]) => ({ path, content: tab.content }))
}

export function anyTabDirty(
  tabs: Record<string, EditorTabState>,
  getAltVersionId?: (path: string) => number | null | undefined,
): boolean {
  return Object.entries(tabs).some(([path, tab]) => isTabDirty(tab, getAltVersionId?.(path)))
}
