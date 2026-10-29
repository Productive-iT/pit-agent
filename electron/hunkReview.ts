import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

export type ReviewableTool = {
  name: string
  args: Record<string, any>
}

export type ReviewHunk = {
  id: string
  path: string
  oldString: string
  newString: string
  beforeHash: string
}

export type HunkApplication = {
  applied: number
  files: string[]
}

const REVIEWABLE = new Set(['write_file', 'create_file', 'edit_file', 'multi_file_edit', 'vscode_apply_edit'])

function hash(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex')
}

function itemFor(tool: ReviewableTool): Array<{ path: string; oldString: string; newString: string }> {
  if (tool.name === 'multi_file_edit' && Array.isArray(tool.args.edits)) {
    return tool.args.edits.filter((edit: any) => edit && typeof edit.path === 'string' && typeof edit.old_string === 'string' && typeof edit.new_string === 'string')
      .map((edit: any) => ({ path: edit.path, oldString: edit.old_string, newString: edit.new_string }))
  }
  if (typeof tool.args.path !== 'string') return []
  if (tool.name === 'write_file' || tool.name === 'create_file') {
    return [{ path: tool.args.path, oldString: '', newString: String(tool.args.content || '') }]
  }
  if (typeof tool.args.old_string !== 'string' || typeof tool.args.new_string !== 'string') return []
  return [{ path: tool.args.path, oldString: tool.args.old_string, newString: tool.args.new_string }]
}

export async function buildReviewHunks(tool: ReviewableTool): Promise<ReviewHunk[]> {
  if (!REVIEWABLE.has(tool.name)) return []
  const hunks: ReviewHunk[] = []
  for (const [index, item] of itemFor(tool).entries()) {
    let before = ''
    try { before = await fs.promises.readFile(path.resolve(item.path), 'utf8') } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error
    }
    hunks.push({
      id: `hunk-${index + 1}`,
      path: path.resolve(item.path),
      oldString: item.oldString,
      newString: item.newString,
      beforeHash: hash(before),
    })
  }
  return hunks
}

export function selectedReviewHunks(hunks: ReviewHunk[], selectedIds?: string[]): ReviewHunk[] {
  if (selectedIds === undefined) return hunks
  const selected = new Set(selectedIds)
  return hunks.filter((hunk) => selected.has(hunk.id))
}

export function describeReviewHunks(hunks: ReviewHunk[]): string {
  const detail = hunks.map((hunk) => [
    `${hunk.id}: ${hunk.path}`,
    '--- before ---', hunk.oldString || '(empty)',
    '--- after ---', hunk.newString || '(empty)',
  ].join('\n')).join('\n\n')
  return `Patch review: ${hunks.length} hunk${hunks.length === 1 ? '' : 's'}; choose which changes to accept.\n\n${detail}`.slice(0, 20_000)
}

/** Apply only accepted hunks, refusing to write if any reviewed file changed meanwhile. */
export async function applyReviewHunks(hunks: ReviewHunk[]): Promise<HunkApplication | { error: string }> {
  if (hunks.length === 0) return { applied: 0, files: [] }
  const byFile = new Map<string, ReviewHunk[]>()
  for (const hunk of hunks) byFile.set(hunk.path, [...(byFile.get(hunk.path) || []), hunk])
  const originals = new Map<string, string>()
  const nextContents = new Map<string, string>()
  for (const [file, fileHunks] of byFile) {
    let current: string
    try { current = await fs.promises.readFile(file, 'utf8') } catch (error: any) {
      if (error?.code !== 'ENOENT') return { error: `Cannot review ${file}: ${error?.message || String(error)}` }
      current = ''
    }
    originals.set(file, current)
    if (hash(current) !== fileHunks[0].beforeHash) return { error: `Stale hunk review: ${file} changed after the preview. Review it again.` }
    for (const hunk of fileHunks) {
      if (hunk.oldString && !current.includes(hunk.oldString)) return { error: `Stale hunk review: ${file} no longer contains the reviewed text.` }
      current = hunk.oldString ? current.replace(hunk.oldString, hunk.newString) : hunk.newString
    }
    nextContents.set(file, current)
  }
  const written: string[] = []
  try {
    for (const [file, content] of nextContents) {
      await fs.promises.mkdir(path.dirname(file), { recursive: true })
      await fs.promises.writeFile(file, content, 'utf8')
      written.push(file)
    }
  } catch (error: any) {
    for (const file of written) await fs.promises.writeFile(file, originals.get(file) || '', 'utf8').catch(() => {})
    return { error: `Hunk application rolled back: ${error?.message || String(error)}` }
  }
  return { applied: hunks.length, files: written }
}
