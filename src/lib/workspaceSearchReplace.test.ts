import { describe, expect, it } from 'vitest'
import {
  applySelectedMatchesToContent,
  buildSearchRegExp,
  expandReplaceTemplate,
  findMatchesInContent,
  pathMatchesGlobs,
} from './workspaceSearchReplace'

describe('workspaceSearchReplace', () => {
  it('supports regex capture groups in replace templates', () => {
    const regexp = buildSearchRegExp('foo(\\d+)', { regex: true, caseSensitive: true })
    const matches = findMatchesInContent('a.ts', 'foo12 bar foo99', regexp, 'n$1', 10)
    expect(matches).toHaveLength(2)
    expect(matches[0].lineAfter).toBe('n12 bar foo99')
    const next = applySelectedMatchesToContent('foo12 bar foo99', matches, 'n$1', () => buildSearchRegExp('foo(\\d+)', { regex: true, caseSensitive: true }))
    expect(next).toBe('n12 bar n99')
    const capture = /foo(\d+)/.exec('foo12')!
    expect(expandReplaceTemplate('X$&Y$1', capture)).toBe('Xfoo12Y12')
  })

  it('honors case and whole-word options', () => {
    const sensitive = buildSearchRegExp('Foo', { caseSensitive: true })
    expect(findMatchesInContent('a.ts', 'Foo foo', sensitive, '', 10)).toHaveLength(1)
    const word = buildSearchRegExp('foo', { wholeWord: true, caseSensitive: false })
    expect(findMatchesInContent('a.ts', 'foo food', word, '', 10)).toHaveLength(1)
  })

  it('filters include/exclude globs', () => {
    expect(pathMatchesGlobs('src/a.ts', ['**/*.ts'], [])).toBe(true)
    expect(pathMatchesGlobs('src/a.ts', ['**/*.ts'], ['**/a.ts'])).toBe(false)
    expect(pathMatchesGlobs('readme.md', ['**/*.ts'], [])).toBe(false)
  })

  it('keeps mixed CRLF/LF endings byte-for-byte except replaced text', () => {
    const content = 'alpha\r\nbeta\ngamma\r\n'
    const regexp = buildSearchRegExp('beta', {})
    const matches = findMatchesInContent('mixed.txt', content, regexp, 'BETA', 10)
    const next = applySelectedMatchesToContent(content, matches, 'BETA', () => buildSearchRegExp('beta', {}))
    expect(next).toBe('alpha\r\nBETA\ngamma\r\n')
  })

  it('keeps a leading BOM after replace', () => {
    const content = '\uFEFFold value'
    const regexp = buildSearchRegExp('old', {})
    const matches = findMatchesInContent('bom.txt', content, regexp, 'new', 10)
    const next = applySelectedMatchesToContent(content, matches, 'new', () => buildSearchRegExp('old', {}))
    expect(next.startsWith('\uFEFF')).toBe(true)
    expect(next).toBe('\uFEFFnew value')
  })
})
