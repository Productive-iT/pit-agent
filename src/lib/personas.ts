/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Local named personas. A persona adds extra instructions on top of the base
 * system prompt. It never replaces the built-in prompt, safety rules,
 * workspace grounding, AGENTS.md rules, or custom rules.
 */
import type { Persona } from '../types'

export const MAX_PERSONAS = 30
export const MAX_PERSONA_NAME_CHARS = 60
export const MAX_PERSONA_INSTRUCTIONS_CHARS = 4_000

/** Trimmed persona record, or null when the id or name is missing. */
export function sanitizePersona(value: unknown): Persona | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 80) : ''
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, MAX_PERSONA_NAME_CHARS) : ''
  if (!id || !name) return null
  const instructions = typeof raw.instructions === 'string' ? raw.instructions.trim().slice(0, MAX_PERSONA_INSTRUCTIONS_CHARS) : ''
  return { id, name, instructions }
}

/** Valid persona list with duplicate ids dropped and the count capped. */
export function normalizePersonas(value: unknown): Persona[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const personas: Persona[] = []
  for (const item of value) {
    const persona = sanitizePersona(item)
    if (!persona || seen.has(persona.id)) continue
    seen.add(persona.id)
    personas.push(persona)
    if (personas.length >= MAX_PERSONAS) break
  }
  return personas
}

/** Keep the selected id only when it points at a stored persona. */
export function normalizeActivePersonaId(value: unknown, personas: Persona[]): string {
  const id = typeof value === 'string' ? value.trim() : ''
  return id && personas.some((persona) => persona.id === id) ? id : ''
}

export function normalizePersonaSettings(settings: { personas?: unknown; activePersonaId?: unknown } = {}) {
  const personas = normalizePersonas(settings.personas)
  return {
    personas,
    activePersonaId: normalizeActivePersonaId(settings.activePersonaId, personas),
  }
}

/** The persona that changes the system prompt, or null when personas are off or instructions are blank. */
export function resolveActivePersona(settings: { personas?: unknown; activePersonaId?: unknown }): Persona | null {
  const personas = normalizePersonas(settings.personas)
  const id = normalizeActivePersonaId(settings.activePersonaId, personas)
  if (!id) return null
  const persona = personas.find((item) => item.id === id)
  return persona && persona.instructions.trim() ? persona : null
}
