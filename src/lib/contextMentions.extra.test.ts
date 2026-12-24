import { describe, expect, it } from 'vitest'
import {
  MAX_MENTION_ITEMS, MENTION_BUDGET_DEFAULT_TOKENS,
  buildCodebaseMentionItems, buildContextMentionItems, buildDiffMentionItems, buildMentionMenuItems, buildSymbolMentionItems,
  clampMentionBudgetTokens, contextHintFromMentions, estimateMentionTokens, mentionId, normalizeMentionSettings,
} from './contextMentions'

describe('mention kinds and menu', () => {
  const workspace = 'C:/work'
  const files = [
    { name: 'src', path: 'C:/work/src', isDirectory: true },
    { name: 'app.ts', path: 'C:/work/src/app.ts', isDirectory: false },
    { name: 'README.md', path: 'C:/work/README.md', isDirectory: false },
    { name: 'AGENTS.md', path: 'C:/work/AGENTS.md', isDirectory: false },
    { name: '.env', path: 'C:/work/.env', isDirectory: false },
  ]
  const symbols = [
    { symbol: 'buildReport', path: 'src/report.ts', line: 12 },
    { symbol: 'runMention', path: 'src/mentions.ts', line: 4 },
    { symbol: 'leaked', path: '.env', line: 1 },
  ]

  it('builds file, folder, document, rules, symbol and diff candidates grouped by kind', () => {
    const items = buildMentionMenuItems({
      files, workspacePath: workspace, symbols,
      changedFiles: [{ path: 'src/app.ts', scope: 'working' }],
      query: '',
    })
    const kinds = items.map((item) => item.kind)
    expect(kinds).toContain('rules')
    expect(kinds).toContain('file')
    expect(kinds).toContain('folder')
    expect(kinds).toContain('document')
    expect(kinds).toContain('symbol')
    expect(kinds).toContain('diff')
    expect(kinds).not.toContain('codebase')
    expect(items.map((item) => item.relativePath)).not.toContain('.env')
    expect(items.some((item) => item.symbol === 'leaked')).toBe(false)
    const firstIndex = (kind: (typeof kinds)[number]) => kinds.indexOf(kind)
    expect(firstIndex('rules')).toBeLessThan(firstIndex('file'))
    expect(firstIndex('file')).toBeLessThan(firstIndex('folder'))
    expect(firstIndex('folder')).toBeLessThan(firstIndex('symbol'))
    expect(firstIndex('symbol')).toBeLessThan(firstIndex('diff'))
    expect(items.filter((item) => item.kind === 'diff').map((item) => item.scope)).toEqual(['file', 'staged', 'working'])
  })

  it('fuzzy ranks queries and caps the menu at 50 items', () => {
    const many = Array.from({ length: 120 }, (_, index) => ({ name: `file-${index}.ts`, path: `C:/work/src/file-${index}.ts`, isDirectory: false }))
    const capped = buildMentionMenuItems({ files: many, workspacePath: workspace, query: '' })
    expect(capped).toHaveLength(MAX_MENTION_ITEMS)
    expect(buildContextMentionItems(files, workspace, 'appts')[0].relativePath).toBe('src/app.ts')
    expect(buildSymbolMentionItems(symbols, workspace, 'buildRep')[0]).toMatchObject({ kind: 'symbol', name: 'buildReport', relativePath: 'src/report.ts:12' })
    expect(buildDiffMentionItems([{ path: 'src/app.ts', scope: 'staged' }], workspace, 'staged')[0].name).toBe('Staged diff')
  })

  it('shows @codebase only when the semantic index is enabled and ready', () => {
    expect(buildCodebaseMentionItems('', { semanticIndexEnabled: false, semanticIndexReady: true })).toEqual([])
    expect(buildCodebaseMentionItems('', { semanticIndexEnabled: true, semanticIndexReady: false })).toEqual([])
    expect(buildCodebaseMentionItems('code', { semanticIndexEnabled: true, semanticIndexReady: true })).toHaveLength(1)
    const ready = buildMentionMenuItems({ files, workspacePath: workspace, query: 'code', semanticIndexEnabled: true, semanticIndexReady: true })
    expect(ready.some((item) => item.kind === 'codebase')).toBe(true)
    const off = buildMentionMenuItems({ files, workspacePath: workspace, query: 'code', semanticIndexEnabled: false, semanticIndexReady: false })
    expect(off.some((item) => item.kind === 'codebase')).toBe(false)
  })

  it('normalizes the mention budget setting and estimates tokens at chars/4', () => {
    expect(MENTION_BUDGET_DEFAULT_TOKENS).toBe(12000)
    expect(normalizeMentionSettings({})).toEqual({ mentionBudgetTokens: 12000 })
    expect(clampMentionBudgetTokens('50')).toBe(100)
    expect(clampMentionBudgetTokens('999999')).toBe(200000)
    expect(clampMentionBudgetTokens('abc')).toBe(12000)
    expect(estimateMentionTokens('abcd')).toBe(1)
    expect(estimateMentionTokens('abcde')).toBe(2)
  })

  it('creates stable mention ids and attaches resolved context', () => {
    expect(mentionId({ kind: 'file', path: 'C:/work/App.ts' })).toBe('file:c:/work/app.ts')
    expect(mentionId({ kind: 'symbol', path: 'C:/work/a.ts', symbol: 'Foo', line: 3 })).toBe('symbol:c:/work/a.ts:3:foo')
    expect(mentionId({ kind: 'diff', scope: 'staged' })).toBe('diff:staged:')
    expect(mentionId({ kind: 'codebase' })).toBe('codebase')
    const hint = contextHintFromMentions([
      { id: 'a', kind: 'file', name: 'a.ts', relativePath: 'a.ts', tokens: 3, trimmed: false, content: '[file] a.ts', request: { kind: 'file', path: 'a.ts' } },
    ])
    expect(hint).toBe('Attached context:\n[file] a.ts')
  })
})
