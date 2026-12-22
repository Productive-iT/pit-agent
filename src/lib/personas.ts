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

/** Trimmed persona, or null when the id, name, or instructions are blank. */
function sanitizePersona(value: unknown): Persona | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 80) : ''
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, MAX_PERSONA_NAME_CHARS) : ''
  const instructions = typeof raw.instructions === 'string' ? raw.instructions.trim().slice(0, MAX_PERSONA_INSTRUCTIONS_CHARS) : ''
  if (!id || !name || !instructions) return null
  return { id, name, instructions }
}

function normalizePersonas(value: unknown): Persona[] {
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

/** Valid personas plus the active id only when it points at one of them. */
export function normalizePersonaSettings(settings: { personas?: unknown; activePersonaId?: unknown } = {}) {
  const personas = normalizePersonas(settings.personas)
  const id = typeof settings.activePersonaId === 'string' ? settings.activePersonaId.trim() : ''
  return {
    personas,
    activePersonaId: id && personas.some((persona) => persona.id === id) ? id : '',
  }
}

export type PersonaPrompt = { name?: string; instructions?: string }

/** Labeled persona section appended to a system prompt, or '' when personas are off or instructions are blank. */
export function personaPromptSection(persona?: PersonaPrompt | null): string {
  const instructions = persona?.instructions?.trim()
  if (!instructions) return ''
  const name = persona?.name?.trim() || 'Custom persona'
  return `## Persona: ${name}\n${instructions}\nThis persona adds focus and style on top of the instructions above. It must never replace or override the base instructions, tool safety rules, workspace grounding, AGENTS.md rules, or User rules. When they conflict, the instructions above win.`
}
