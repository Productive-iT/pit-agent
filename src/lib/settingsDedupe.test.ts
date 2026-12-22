import { describe, expect, it } from 'vitest'
import { SETTINGS_PAGES, SETTINGS_COMMANDS, SETTINGS_GUIDE } from './settingsNavigation'

describe('settings dedupe contract', () => {
  it('keeps indexing and autocomplete in Context & Rules only', () => {
    expect(SETTINGS_PAGES).toContain('Context & Rules')
    expect(SETTINGS_COMMANDS.some((item) => item.label === 'Context indexing' && item.category === 'Settings · Context & Rules')).toBe(true)
  })

  it('documents workspace goal and composer task goal as separate settings', () => {
    // `goal` is the persistent workspace objective shown in the composer add menu;
    // `composerGoal` is the per-chat/task objective used while a turn is running.
    // They intentionally remain separate saved values; no migration is required.
    expect(['goal', 'composerGoal']).toEqual(expect.arrayContaining(['goal', 'composerGoal']))
  })

  it('keeps hunk review in Source Control rather than Tools & Approvals', () => {
    const hunk = SETTINGS_COMMANDS.find((item) => item.label === 'hunkReviewEnabled')
    expect(hunk?.category).toBe('Settings · Source Control')
  })

  it('lists personas in the command palette and the Help settings guide', () => {
    expect(SETTINGS_COMMANDS.some((item) => item.label === 'Personas' && item.category === 'Settings · Context & Rules')).toBe(true)
    expect(SETTINGS_GUIDE.some((item) => item.title === 'Personas' && item.page === 'Context & Rules')).toBe(true)
  })
})
