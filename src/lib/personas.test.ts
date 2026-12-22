import { describe, expect, it } from 'vitest'
import {
  MAX_PERSONAS, MAX_PERSONA_INSTRUCTIONS_CHARS, MAX_PERSONA_NAME_CHARS,
  normalizeActivePersonaId, normalizePersonaSettings, normalizePersonas, resolveActivePersona, sanitizePersona,
} from './personas'

describe('personas', () => {
  it('trims fields and drops entries without an id or name', () => {
    expect(sanitizePersona({ id: ' p1 ', name: ' Reviewer ', instructions: ' Lead with risks. ' })).toEqual({ id: 'p1', name: 'Reviewer', instructions: 'Lead with risks.' })
    expect(sanitizePersona({ name: 'No id', instructions: 'x' })).toBeNull()
    expect(sanitizePersona({ id: 'p2', name: '   ', instructions: 'x' })).toBeNull()
    expect(sanitizePersona('not an object')).toBeNull()
    expect(normalizePersonas('bad input')).toEqual([])
  })

  it('caps name and instruction length, drops duplicate ids, and caps the persona count', () => {
    const long = sanitizePersona({ id: 'long', name: 'n'.repeat(MAX_PERSONA_NAME_CHARS + 20), instructions: 'i'.repeat(MAX_PERSONA_INSTRUCTIONS_CHARS + 50) })
    expect(long?.name).toHaveLength(MAX_PERSONA_NAME_CHARS)
    expect(long?.instructions).toHaveLength(MAX_PERSONA_INSTRUCTIONS_CHARS)
    expect(normalizePersonas([
      { id: 'dup', name: 'First', instructions: 'a' },
      { id: 'dup', name: 'Second', instructions: 'b' },
    ])).toEqual([{ id: 'dup', name: 'First', instructions: 'a' }])
    const many = Array.from({ length: MAX_PERSONAS + 5 }, (_, index) => ({ id: `p${index}`, name: `Persona ${index}`, instructions: 'x' }))
    expect(normalizePersonas(many)).toHaveLength(MAX_PERSONAS)
  })

  it('keeps only an active id that exists and treats blank instructions as off', () => {
    const personas = normalizePersonas([
      { id: 'a', name: 'Alpha', instructions: 'Be brief.' },
      { id: 'b', name: 'Beta', instructions: '   ' },
    ])
    expect(normalizeActivePersonaId('a', personas)).toBe('a')
    expect(normalizeActivePersonaId('missing', personas)).toBe('')
    expect(normalizeActivePersonaId(undefined, personas)).toBe('')
    expect(normalizePersonaSettings({ personas: [{ id: 'a', name: 'Alpha', instructions: 'x' }], activePersonaId: 'a' })).toEqual({
      personas: [{ id: 'a', name: 'Alpha', instructions: 'x' }],
      activePersonaId: 'a',
    })
    expect(resolveActivePersona({ personas, activePersonaId: 'a' })).toEqual({ id: 'a', name: 'Alpha', instructions: 'Be brief.' })
    expect(resolveActivePersona({ personas, activePersonaId: 'b' })).toBeNull()
    expect(resolveActivePersona({ personas, activePersonaId: '' })).toBeNull()
    expect(resolveActivePersona({})).toBeNull()
  })
})
