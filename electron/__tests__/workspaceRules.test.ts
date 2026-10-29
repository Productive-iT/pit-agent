// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { loadWorkspaceRules } from '../workspaceRules'

let root: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-rules-'))
  fs.mkdirSync(path.join(root, 'src', 'feature'), { recursive: true })
  fs.mkdirSync(path.join(root, 'node_modules', 'hidden'), { recursive: true })
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'Use the local test command.\nAPI_KEY=should-not-appear')
  fs.writeFileSync(path.join(root, 'src', 'feature', 'AGENTS.md'), 'Feature files need focused tests.')
  fs.writeFileSync(path.join(root, 'node_modules', 'hidden', 'AGENTS.md'), 'Ignored dependency rule')
})

afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('workspace rules', () => {
  it('loads root rules and redacts key-shaped values without network access', async () => {
    const result = await loadWorkspaceRules(root)
    expect(result.version).toBe(1)
    expect(result.content).toContain('Rules from AGENTS.md')
    expect(result.content).toContain('API_KEY: [redacted]')
    expect(result.content).not.toContain('should-not-appear')
    expect(result.content).not.toContain('Ignored dependency rule')
  })

  it('adds the most specific nested rules when a mentioned path is in that scope', async () => {
    const result = await loadWorkspaceRules(root, ['src/feature/example.ts'])
    expect(result.rules.map((rule) => rule.path)).toEqual(['AGENTS.md', 'src/feature/AGENTS.md'])
  })

  it('caps the returned rule content', async () => {
    fs.writeFileSync(path.join(root, 'AGENTS.md'), 'x'.repeat(30_000))
    const result = await loadWorkspaceRules(root)
    expect(result.content.length).toBeLessThanOrEqual(12_000)
  })
})
