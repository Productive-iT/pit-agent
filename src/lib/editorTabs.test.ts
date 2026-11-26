import { describe, expect, it } from 'vitest'
import {
  applyEditToTab,
  collectDirtyFiles,
  createCleanTab,
  isTabDirty,
  markTabDirty,
  markTabSaved,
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
})
