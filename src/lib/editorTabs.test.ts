import { describe, expect, it } from 'vitest'
import {
  applyEditToTab,
  collectDirtyFiles,
  createCleanTab,
  isTabDirty,
  markTabDirty,
  markTabSaved,
  setSavedAltVersion,
} from './editorTabs'

describe('editorTabs version dirty tracking', () => {
  it('marks dirty on edit and clean on save', () => {
    const clean = createCleanTab('one')
    expect(isTabDirty(clean)).toBe(false)
    const edited = applyEditToTab(clean, 'two')
    expect(isTabDirty(edited)).toBe(true)
    expect(collectDirtyFiles({ 'a.ts': edited })).toEqual([{ path: 'a.ts', content: 'two' }])
    const saved = markTabSaved(edited)
    expect(isTabDirty(saved)).toBe(false)
  })

  it('markTabDirty bumps even when content is unchanged', () => {
    const clean = createCleanTab('same')
    expect(isTabDirty(markTabDirty(clean))).toBe(true)
  })

  it('undo to saved content clears dirty without a Monaco model', () => {
    const clean = createCleanTab('saved')
    const edited = applyEditToTab(clean, 'edited')
    expect(isTabDirty(edited)).toBe(true)
    const undone = applyEditToTab(edited, 'saved')
    expect(isTabDirty(undone)).toBe(false)
    expect(collectDirtyFiles({ 'a.ts': undone })).toEqual([])
  })

  it('uses Monaco alternativeVersionId when available', () => {
    let tab = createCleanTab('saved')
    tab = setSavedAltVersion(tab, 1)
    expect(isTabDirty(tab, 1)).toBe(false)
    tab = applyEditToTab(tab, 'edited')
    expect(isTabDirty(tab, 2)).toBe(true)
    expect(isTabDirty(tab, 1)).toBe(false)
  })
})
