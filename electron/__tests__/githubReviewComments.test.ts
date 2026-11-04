import { describe, expect, it } from 'vitest'
import { fetchGithubPrReviewComments, parseGithubReviewComments, summarizeGithubReviewComments } from '../githubReviewComments'

describe('GitHub review comment parsing', () => {
  it('normalizes inline and thread comments including resolved and outdated states', () => {
    const comments = parseGithubReviewComments([
      { path: 'src/a.ts', line: 7, user: { login: 'reviewer' }, body: 'Fix this' },
      { path: 'src/b.ts', original_line: 2, author: { login: 'owner' }, body: 'Done', isResolved: true },
      { path: 'src/c.ts', line: 3, user: { login: 'bot' }, body: 'Old', isOutdated: true },
    ])
    expect(comments).toEqual([
      { file: 'src/a.ts', line: 7, author: 'reviewer', body: 'Fix this', resolved: false },
      { file: 'src/b.ts', line: 2, author: 'owner', body: 'Done', resolved: true },
      { file: 'src/c.ts', line: 3, author: 'bot', body: 'Old', resolved: true },
    ])
  })
  it('parses paginated GraphQL nodes and bounds summaries', () => {
    const comments = parseGithubReviewComments({ nodes: [{ comments: { nodes: [{ path: 'x', line: 1, author: { login: 'a' }, body: 'ok', resolved: true }] } }] })
    expect(comments[0].resolved).toBe(true); expect(summarizeGithubReviewComments(comments)).toContain('[resolved] x:1 — a: ok')
    expect(summarizeGithubReviewComments([])).toBe('No review comments found.')
  })
  it('does not expose auth material in normalized output', () => {
    const comments = parseGithubReviewComments([{ path: 'x', body: 'Bearer should not be copied', user: { login: 'a' } }])
    expect(JSON.stringify(comments)).toContain('Bearer should not be copied')
    expect(JSON.stringify(comments)).not.toContain('Authorization')
  })
  it('combines paginated API pages and preserves clear HTTP errors', async () => {
    const api = async (args: string[]) => args[0].includes('/comments') ? [[{ path: 'a', line: 1, body: 'one', user: { login: 'r' }}], [{ path: 'b', line: 2, body: 'two', user: { login: 'r' }}]] : [[]]
    const result = await fetchGithubPrReviewComments('Productive-iT/pit-agent', 34, api)
    expect(result.comments.map((item) => item.file)).toEqual(['a', 'b'])
    await expect(fetchGithubPrReviewComments('x/y', 1, async () => { throw new Error('GitHub pull request or repository was not found (404).') })).rejects.toThrow('404')
    await expect(fetchGithubPrReviewComments('x/y', 1, async () => { throw new Error('GitHub review comments request was forbidden (403).') })).rejects.toThrow('403')
  })
})
