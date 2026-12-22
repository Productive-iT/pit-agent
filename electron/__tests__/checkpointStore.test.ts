// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  checkpointLabel, createCheckpoint, discardCheckpoint, finalizeCheckpoint, listCheckpointSummaries, listCheckpoints,
  MAX_CHECKPOINT_BYTES, MAX_CHECKPOINT_FILE_BYTES, MAX_CHECKPOINTS_PER_SESSION, restoreCheckpoint,
} from '../checkpointStore'

let root: string
let otherRoot: string
let checkpoints: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-checkpoint-'))
  otherRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-checkpoint-other-'))
  checkpoints = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-checkpoint-store-'))
})

afterEach(() => {
  for (const dir of [root, otherRoot, checkpoints]) fs.rmSync(dir, { recursive: true, force: true })
})

async function snapshotEdit(sessionId: string, file: string, before: string, after: string, label: string) {
  fs.writeFileSync(file, before)
  const checkpoint = await createCheckpoint(checkpoints, { sessionId, workspace: root, label, paths: [file] })
  fs.writeFileSync(file, after)
  await finalizeCheckpoint(checkpoints, checkpoint!)
  return checkpoint!
}

describe('checkpointStore', () => {
  it('restores edited files and removes files created after the checkpoint', async () => {
    const existing = path.join(root, 'existing.txt')
    const created = path.join(root, 'created.txt')
    fs.writeFileSync(existing, 'before')
    const checkpoint = await createCheckpoint(checkpoints, {
      sessionId: 'session-one', workspace: root, label: 'edit files', paths: [existing, created],
    })
    expect(checkpoint).not.toBeNull()
    fs.writeFileSync(existing, 'after')
    fs.writeFileSync(created, 'new')
    await finalizeCheckpoint(checkpoints, checkpoint!)

    const result = await restoreCheckpoint(checkpoints, 'session-one', checkpoint!.id, { workspace: root })
    expect(fs.readFileSync(existing, 'utf-8')).toBe('before')
    expect(fs.existsSync(created)).toBe(false)
    expect(result.restored).toEqual(['existing.txt'])
    expect(result.removed).toEqual(['created.txt'])
  })

  it('creates a separate finalized checkpoint before each agent edit and lists a newest-first timeline', async () => {
    const first = path.join(root, 'a.txt')
    const second = path.join(root, 'b.txt')
    fs.writeFileSync(first, 'a-before')
    const one = await createCheckpoint(checkpoints, {
      sessionId: 'timeline', workspace: root, label: checkpointLabel('edit_file', [first], root), paths: [first], taskId: 'task-1',
    })
    expect(one?.status).toBe('pending')
    fs.writeFileSync(first, 'a-agent')
    await finalizeCheckpoint(checkpoints, one!)

    fs.writeFileSync(second, 'b-before')
    const two = await createCheckpoint(checkpoints, {
      sessionId: 'timeline', workspace: root, label: checkpointLabel('write_file', [second], root), paths: [second], taskId: 'task-2',
    })
    fs.writeFileSync(second, 'b-agent')
    await finalizeCheckpoint(checkpoints, two!)

    const summaries = await listCheckpointSummaries(checkpoints, 'timeline')
    expect(summaries.map((item) => item.id)).toEqual([two!.id, one!.id])
    expect(summaries[0]).toMatchObject({ label: 'Write b.txt', files: ['b.txt'], status: 'finalized', taskId: 'task-2' })
    expect(summaries[1]).toMatchObject({ label: 'Edit a.txt', files: ['a.txt'], status: 'finalized', taskId: 'task-1' })
    expect(summaries[0].createdAt).toBeGreaterThan(summaries[1].createdAt)
    expect(summaries[0]).not.toHaveProperty('contentBase64')
    expect(summaries[0].bytes).toBe('b-before'.length)
  })

  it('builds concise checkpoint labels for single and multi-file edits', () => {
    expect(checkpointLabel('edit_file', [path.join(root, 'src', 'app.ts')], root)).toBe('Edit src/app.ts')
    expect(checkpointLabel('multi_file_edit', [path.join(root, 'a.ts'), path.join(root, 'b.ts')], root)).toBe('Edit 2 files')
    expect(checkpointLabel('write_file', [path.join(root, 'a.ts'), path.join(root, 'b.ts')], root)).toBe('Write a.ts and 1 more')
    expect(checkpointLabel('delete_file', [path.join(otherRoot, 'outside.ts')], root)).toBe('Delete')
  })

  it('lists newest checkpoints and ignores paths outside the workspace', async () => {
    const file = path.join(root, 'a.txt')
    fs.writeFileSync(file, 'a')
    await createCheckpoint(checkpoints, { sessionId: 'session-two', workspace: root, label: 'one', paths: [file, path.join(root, '..', 'outside')] })
    expect(await listCheckpoints(checkpoints, 'session-two')).toHaveLength(1)
    expect((await listCheckpoints(checkpoints, 'session-two'))[0].files).toHaveLength(1)
  })

  it('records oversized files as skipped instead of copying them', async () => {
    const file = path.join(root, 'large.bin')
    fs.writeFileSync(file, Buffer.alloc(MAX_CHECKPOINT_FILE_BYTES + 1))
    const checkpoint = await createCheckpoint(checkpoints, { sessionId: 'large', workspace: root, label: 'large', paths: [file] })
    expect(checkpoint?.files[0].skipped).toContain('file exceeds checkpoint size limit')
  })

  it('skips extra files once a checkpoint reaches the total size cap', async () => {
    const fileSize = 1_900_000
    const count = Math.ceil(MAX_CHECKPOINT_BYTES / fileSize) + 1
    const paths = Array.from({ length: count }, (_, index) => {
      const file = path.join(root, `part-${index}.bin`)
      fs.writeFileSync(file, Buffer.alloc(fileSize, index + 1))
      return file
    })
    const checkpoint = await createCheckpoint(checkpoints, { sessionId: 'total-cap', workspace: root, label: 'big', paths })
    const stored = checkpoint!.files.filter((file) => typeof file.contentBase64 === 'string')
    const skipped = checkpoint!.files.filter((file) => file.skipped)
    expect(stored.length).toBeGreaterThan(0)
    expect(skipped.length).toBeGreaterThan(0)
    expect(skipped[skipped.length - 1].skipped).toContain('checkpoint size limit reached')
    const storedBytes = stored.reduce((sum, file) => sum + Buffer.byteLength(file.contentBase64!, 'base64'), 0)
    expect(storedBytes).toBeLessThanOrEqual(MAX_CHECKPOINT_BYTES)
  })

  it('keeps only the newest bounded set per session without evicting the new checkpoint', async () => {
    const file = path.join(root, 'bounded.txt')
    fs.writeFileSync(file, 'x')
    for (let index = 0; index < MAX_CHECKPOINTS_PER_SESSION + 2; index++) {
      await createCheckpoint(checkpoints, { sessionId: 'bounded', workspace: root, label: `edit ${index}`, paths: [file] })
    }
    const retained = await listCheckpoints(checkpoints, 'bounded')
    expect(retained).toHaveLength(MAX_CHECKPOINTS_PER_SESSION)
    expect(retained[0].label).toBe(`edit ${MAX_CHECKPOINTS_PER_SESSION + 1}`)
    expect(retained.some((item) => item.label === 'edit 0')).toBe(false)
    expect(retained.some((item) => item.label === 'edit 1')).toBe(false)
  })

  it('refuses to restore a checkpoint that was not finalized', async () => {
    const file = path.join(root, 'unfinished.txt')
    fs.writeFileSync(file, 'before')
    const checkpoint = await createCheckpoint(checkpoints, { sessionId: 'unfinished', workspace: root, label: 'edit', paths: [file] })
    fs.writeFileSync(file, 'after')
    await expect(restoreCheckpoint(checkpoints, 'unfinished', checkpoint!.id, { workspace: root })).rejects.toThrow(/not finalized/)
    expect(fs.readFileSync(file, 'utf-8')).toBe('after')
    expect((await listCheckpointSummaries(checkpoints, 'unfinished'))[0].status).toBe('pending')
  })

  it('discards a pending checkpoint when the agent tool failed', async () => {
    const file = path.join(root, 'discard.txt')
    fs.writeFileSync(file, 'before')
    const checkpoint = await createCheckpoint(checkpoints, { sessionId: 'discard', workspace: root, label: 'edit', paths: [file] })
    await discardCheckpoint(checkpoints, checkpoint!)
    expect(await listCheckpoints(checkpoints, 'discard')).toHaveLength(0)
  })

  it('refuses to overwrite a user edit made after the agent change', async () => {
    const file = path.join(root, 'user-edit.txt')
    const checkpoint = await snapshotEdit('safe-undo', file, 'before', 'agent result', 'agent edit')
    fs.writeFileSync(file, 'user edit after agent')

    await expect(restoreCheckpoint(checkpoints, 'safe-undo', checkpoint.id, { workspace: root })).rejects.toThrow(/changed after checkpoint/)
    expect(fs.readFileSync(file, 'utf-8')).toBe('user edit after agent')
  })

  it('enforces the active workspace guard before restoring', async () => {
    const file = path.join(root, 'guarded.txt')
    const checkpoint = await snapshotEdit('guard', file, 'before', 'agent result', 'Edit guarded.txt')

    await expect(restoreCheckpoint(checkpoints, 'guard', checkpoint.id)).rejects.toThrow(/open a workspace first/i)
    await expect(restoreCheckpoint(checkpoints, 'guard', checkpoint.id, {})).rejects.toThrow(/open a workspace first/i)
    await expect(restoreCheckpoint(checkpoints, 'guard', checkpoint.id, { workspace: undefined })).rejects.toThrow(/open a workspace first/i)
    await expect(restoreCheckpoint(checkpoints, 'guard', checkpoint.id, { workspace: otherRoot })).rejects.toThrow(/another workspace/)
    await expect(restoreCheckpoint(checkpoints, 'guard', checkpoint.id, { workspace: null })).rejects.toThrow(/open a workspace first/i)
    await expect(restoreCheckpoint(checkpoints, 'guard', checkpoint.id, { workspace: '' })).rejects.toThrow(/open a workspace first/i)
    expect(fs.readFileSync(file, 'utf-8')).toBe('agent result')

    await expect(restoreCheckpoint(checkpoints, 'guard', checkpoint.id, { workspace: root })).resolves.toMatchObject({ restored: ['guarded.txt'] })
    expect(fs.readFileSync(file, 'utf-8')).toBe('before')
  })

  it('refuses a crafted checkpoint whose path escapes the workspace', async () => {
    const sessionDir = path.join(checkpoints, 'escape')
    fs.mkdirSync(sessionDir, { recursive: true })
    const id = 'cp-escape'
    fs.writeFileSync(path.join(sessionDir, `${id}.json`), JSON.stringify({
      version: 1, id, sessionId: 'escape', workspace: root, label: 'escape', createdAt: 1, status: 'finalized',
      files: [{ relativePath: '../outside.txt', existed: false, afterExisted: false }],
    }))
    await expect(restoreCheckpoint(checkpoints, 'escape', id, { workspace: root })).rejects.toThrow(/escaped the workspace/)
    expect(fs.existsSync(path.join(root, '..', 'outside.txt'))).toBe(false)
  })
})
