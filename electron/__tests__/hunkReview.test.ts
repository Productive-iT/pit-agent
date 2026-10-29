// @vitest-environment node
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyReviewHunks, buildReviewHunks, describeReviewHunks, selectedReviewHunks } from '../hunkReview'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }) })

describe('agent hunk review', () => {
  it('builds independent hunks and applies only the selected one', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-hunks-'))
    roots.push(root)
    const first = path.join(root, 'first.ts')
    const second = path.join(root, 'second.ts')
    fs.writeFileSync(first, 'const first = 1\n')
    fs.writeFileSync(second, 'const second = 1\n')
    const hunks = await buildReviewHunks({ name: 'multi_file_edit', args: { edits: [
      { path: first, old_string: '1', new_string: '2' },
      { path: second, old_string: '1', new_string: '3' },
    ] } })
    expect(hunks).toHaveLength(2)
    expect(describeReviewHunks(hunks)).toContain('hunk-1')
    expect(selectedReviewHunks(hunks, ['hunk-1'])).toHaveLength(1)
    expect(await applyReviewHunks(selectedReviewHunks(hunks, ['hunk-1']))).toEqual({ applied: 1, files: [first] })
    expect(fs.readFileSync(first, 'utf8')).toContain('= 2')
    expect(fs.readFileSync(second, 'utf8')).toContain('= 1')
  })

  it('refuses stale hunks before writing', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-stale-hunks-'))
    roots.push(root)
    const file = path.join(root, 'stale.ts')
    fs.writeFileSync(file, 'const value = 1\n')
    const [hunk] = await buildReviewHunks({ name: 'edit_file', args: { path: file, old_string: '1', new_string: '2' } })
    fs.writeFileSync(file, 'const value = 9\n')
    await expect(applyReviewHunks([hunk])).resolves.toMatchObject({ error: expect.stringContaining('Stale hunk review') })
    expect(fs.readFileSync(file, 'utf8')).toContain('= 9')
  })
})
