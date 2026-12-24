// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveContextMentions, isExcludedMentionPath, MENTION_TRIM_MIN_CHARS } from '../mentions'

let workspace: string
let outside: string

beforeEach(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-mentions-'))
  workspace = path.join(base, 'workspace')
  outside = path.join(base, 'outside')
  fs.mkdirSync(path.join(workspace, 'src'), { recursive: true })
  fs.mkdirSync(path.join(workspace, 'docs'), { recursive: true })
  fs.mkdirSync(path.join(workspace, 'config'), { recursive: true })
  fs.mkdirSync(path.join(workspace, '.ssh'), { recursive: true })
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(workspace, 'src', 'app.ts'), 'export function greet(name: string) {\n  return `hello ${name}`\n}\n\nexport const value = 42\n')
  fs.writeFileSync(path.join(workspace, 'docs', 'guide.md'), '# Guide\n\nHow to greet people with the app.\n')
  fs.writeFileSync(path.join(workspace, '.env'), 'API_KEY=super-secret\n')
  fs.writeFileSync(path.join(workspace, '.ssh', 'id_rsa'), 'PRIVATE KEY\n')
  fs.writeFileSync(path.join(workspace, 'config', 'server.pem'), 'CERTIFICATE\n')
  fs.writeFileSync(path.join(outside, 'outside.ts'), 'export const outside = true\n')
})

afterEach(() => {
  fs.rmSync(path.dirname(workspace), { recursive: true, force: true })
})

describe('resolveContextMentions', () => {
  it('attaches a file mention with its contents and token estimate', async () => {
    const result = await resolveContextMentions({ workspace, mentions: [{ kind: 'file', path: 'src/app.ts' }], budgetTokens: 12000 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.blocked).toBe(false)
    expect(result.mentions).toHaveLength(1)
    expect(result.mentions[0]).toMatchObject({ kind: 'file', name: 'app.ts', relativePath: 'src/app.ts', trimmed: false })
    expect(result.mentions[0].content).toContain('export function greet')
    expect(result.mentions[0].tokens).toBe(Math.ceil(result.mentions[0].content.length / 4))
    expect(result.totalTokens).toBe(result.mentions[0].tokens)
  })

  it('attaches a folder as a tree listing and top files only, never whole folders', async () => {
    fs.writeFileSync(path.join(workspace, 'src', 'big.ts'), 'x'.repeat(500) + '\nBIG_FILE_MARKER\n')
    const result = await resolveContextMentions({ workspace, mentions: [{ kind: 'folder', path: 'src' }], budgetTokens: 12000 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const content = result.mentions[0].content
    expect(content).toContain('[folder] src')
    expect(content).toContain('Tree:')
    expect(content).toContain('Top files:')
    expect(content).toContain('src/app.ts')
    expect(content).not.toContain('export function greet')
    expect(content).not.toContain('BIG_FILE_MARKER')
  })

  it('attaches a symbol snippet around the definition line', async () => {
    const result = await resolveContextMentions({
      workspace,
      mentions: [{ kind: 'symbol', path: 'src/app.ts', symbol: 'value', line: 5 }],
      budgetTokens: 12000,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const mention = result.mentions[0]
    expect(mention).toMatchObject({ kind: 'symbol', name: 'value', relativePath: 'src/app.ts:5' })
    expect(mention.content).toContain('export const value = 42')
  })

  it('reads working tree, staged, and single-file diffs through the git dependency', async () => {
    const calls: Array<{ scope: string; filePath?: string }> = []
    const readGitDiff = async (scope: 'working' | 'staged' | 'file', filePath?: string) => {
      calls.push({ scope, filePath })
      return `diff --git a/${filePath || 'all'} (${scope})\n+MARK`
    }
    const result = await resolveContextMentions({
      workspace,
      mentions: [
        { kind: 'diff', scope: 'working' },
        { kind: 'diff', scope: 'staged' },
        { kind: 'diff', scope: 'file', path: 'src/app.ts' },
      ],
      budgetTokens: 12000,
      readGitDiff,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(calls).toEqual([
      { scope: 'working', filePath: undefined },
      { scope: 'staged', filePath: undefined },
      { scope: 'file', filePath: 'src/app.ts' },
    ])
    expect(result.mentions.map((mention) => mention.name)).toEqual(['Working tree diff', 'Staged diff', 'src/app.ts (diff)'])
    expect(result.mentions[2].content).toContain('+MASK'.replace('MASK', 'MARK'))
  })

  it('uses @codebase semantic top 8 chunks when the index is available', async () => {
    const queries: Array<{ query: string; k: number }> = []
    const hits = Array.from({ length: 10 }, (_, index) => ({
      path: 'src/app.ts', startLine: index * 10 + 1, endLine: index * 10 + 10, snippet: `chunk-${index} greet`, score: 1 - index / 20,
    }))
    const result = await resolveContextMentions({
      workspace,
      mentions: [{ kind: 'codebase' }],
      query: 'how does greet work',
      budgetTokens: 12000,
      codebase: async (query, k) => { queries.push({ query, k }); return { hits } },
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(queries).toEqual([{ query: 'how does greet work', k: 8 }])
    expect(result.mentions[0].kind).toBe('codebase')
    expect(result.mentions[0].content).toContain('chunk-0 greet')
    expect(result.mentions[0].content).toContain('chunk-7 greet')
    expect(result.mentions[0].content).not.toContain('chunk-8 greet')
  })

  it('rejects a @codebase mention when the semantic index is not available', async () => {
    const result = await resolveContextMentions({ workspace, mentions: [{ kind: 'codebase' }], query: 'greet', budgetTokens: 12000 })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toMatch(/semantic/)
  })

  it('rejects paths outside the workspace roots', async () => {
    for (const target of ['../outside/outside.ts', outside, path.join(outside, 'outside.ts')]) {
      const result = await resolveContextMentions({ workspace, mentions: [{ kind: 'file', path: target }], budgetTokens: 12000 })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(/outside the open workspace/)
    }
  })

  it('rejects excluded files such as .env, private keys and certificates', async () => {
    for (const target of ['.env', '.ssh/id_rsa', 'config/server.pem']) {
      const result = await resolveContextMentions({ workspace, mentions: [{ kind: 'file', path: target }], budgetTokens: 12000 })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(/excluded files/)
    }
    expect(isExcludedMentionPath(workspace, path.join(workspace, '.env'))).toBe(true)
    expect(isExcludedMentionPath(workspace, path.join(workspace, 'src', 'app.ts'))).toBe(false)
  })

  it('trims the largest attached file when over budget and marks the chip as trimmed', async () => {
    const large = 'line of text\n'.repeat(600)
    fs.writeFileSync(path.join(workspace, 'src', 'large.txt'), large)
    const result = await resolveContextMentions({
      workspace,
      mentions: [{ kind: 'file', path: 'src/large.txt' }, { kind: 'file', path: 'src/app.ts' }],
      budgetTokens: 400,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.blocked).toBe(false)
    expect(result.totalTokens).toBeLessThanOrEqual(400)
    const trimmed = result.mentions.find((mention) => mention.trimmed)
    expect(trimmed?.relativePath).toBe('src/large.txt')
    expect(trimmed?.content).toContain('trimmed to fit mention budget')
    expect(result.mentions.find((mention) => mention.relativePath === 'src/app.ts')?.trimmed).toBe(false)
  })

  it('blocks the send when trimmed content still does not fit the budget', async () => {
    fs.writeFileSync(path.join(workspace, 'src', 'huge.ts'), 'x'.repeat(4000))
    const result = await resolveContextMentions({
      workspace,
      mentions: [{ kind: 'file', path: 'src/huge.ts' }, { kind: 'folder', path: 'src' }],
      budgetTokens: 100,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.blocked).toBe(true)
    expect(result.totalTokens).toBeGreaterThan(100)
    expect(result.message).toMatch(/over the 100-token mention budget/)
    expect(result.mentions.find((mention) => mention.kind === 'file')?.content.length).toBeGreaterThanOrEqual(MENTION_TRIM_MIN_CHARS)
  })

  it('dedupes repeated mentions and caps the number of mentions per message', async () => {
    const deduped = await resolveContextMentions({
      workspace,
      mentions: [{ kind: 'file', path: 'src/app.ts' }, { kind: 'file', path: 'src/app.ts' }],
      budgetTokens: 12000,
    })
    expect(deduped.ok).toBe(true)
    if (deduped.ok) expect(deduped.mentions).toHaveLength(1)

    const tooMany = await resolveContextMentions({
      workspace,
      mentions: Array.from({ length: 21 }, () => ({ kind: 'file' as const, path: 'src/app.ts' })),
      budgetTokens: 12000,
    })
    expect(tooMany.ok).toBe(false)
    if (!tooMany.ok) expect(tooMany.error).toMatch(/Too many mentions/)
  })
})
