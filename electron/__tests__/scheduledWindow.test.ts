import { describe, expect, it } from 'vitest'
import { selectScheduledWindow } from '../handlers/scheduledTasks'

function fake(destroyed = false, focused = false) {
  return { isDestroyed: () => destroyed, isFocused: () => focused }
}

describe('scheduled task window routing', () => {
  it('routes to the focused window only', () => {
    const first = fake(false, false)
    const focused = fake(false, true)
    expect(selectScheduledWindow([first, focused])).toBe(focused)
  })
  it('falls back to the first live window', () => {
    const dead = fake(true, true)
    const first = fake(false, false)
    expect(selectScheduledWindow([dead, first])).toBe(first)
  })
  it('returns undefined when no window is usable', () => {
    expect(selectScheduledWindow([fake(true, false)])).toBeUndefined()
  })
})
