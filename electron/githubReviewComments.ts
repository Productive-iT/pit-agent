import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type GithubReviewComment = {
  file: string
  line: number | null
  author: string
  body: string
  resolved: boolean
}

export function parseGithubReviewComments(payload: unknown): GithubReviewComment[] {
  const rows = (Array.isArray(payload) ? payload.flat(Infinity) : (payload && typeof payload === 'object' && Array.isArray((payload as any).nodes) ? (payload as any).nodes : [])) as any[]
  return rows.flatMap((row: any) => {
    const comments = Array.isArray(row?.comments?.nodes) ? row.comments.nodes : [row]
    return comments.filter(Boolean).map((comment: any) => ({
      file: String(comment.path || comment.file || ''),
      line: Number.isInteger(comment.line) ? comment.line : (Number.isInteger(comment.original_line) ? comment.original_line : null),
      author: String(comment.author?.login || comment.user?.login || comment.author || 'unknown'),
      body: String(comment.body || ''),
      resolved: comment.isResolved === true || comment.resolved === true || comment.isOutdated === true || comment.outdated === true,
    })).filter((comment: GithubReviewComment) => comment.file || comment.body)
  })
}

export function summarizeGithubReviewComments(comments: GithubReviewComment[]): string {
  if (!comments.length) return 'No review comments found.'
  return comments.map((comment) => `${comment.resolved ? '[resolved] ' : ''}${comment.file || 'general'}${comment.line ? `:${comment.line}` : ''} — ${comment.author}: ${comment.body}`).join('\n').slice(0, 12000)
}

async function ghApi(args: string[]): Promise<unknown> {
  try {
    const { stdout } = await execFileAsync('gh', ['api', ...args], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
    return JSON.parse(stdout)
  } catch (error: any) {
    const status = Number(error?.status || 0)
    if (status === 403) throw new Error('GitHub review comments request was forbidden (403).', { cause: error })
    if (status === 404) throw new Error('GitHub pull request or repository was not found (404).', { cause: error })
    throw new Error('Unable to read GitHub review comments.', { cause: error })
  }
}

export async function fetchGithubPrReviewComments(repo: string, pr: number, api: (args: string[]) => Promise<unknown> = ghApi): Promise<{ comments: GithubReviewComment[]; summary: string }> {
  const [inline, reviews] = await Promise.all([
    api([`repos/${repo}/pulls/${pr}/comments`, '--paginate', '--slurp']),
    api([`repos/${repo}/pulls/${pr}/reviews`, '--paginate', '--slurp']),
  ])
  const comments = [...parseGithubReviewComments(inline), ...parseGithubReviewComments(reviews)]
  return { comments, summary: summarizeGithubReviewComments(comments) }
}
