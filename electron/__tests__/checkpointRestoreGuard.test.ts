// @vitest-environment node
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  userData: '',
}))

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => any) => { mocks.handlers.set(channel, handler) },
  },
}))
vi.mock('../projectMemoryStore', () => ({
  loadGlobalNotes: vi.fn(), loadProjectMemory: vi.fn(), loadProjectNotes: vi.fn(),
  saveGlobalNotes: vi.fn(), saveProjectNotes: vi.fn(),
}))
vi.mock('../workspaceRules', () => ({ loadWorkspaceRules: vi.fn() }))
vi.mock('../memoryStore', () => ({
  clearMemories: vi.fn(), deleteMemory: vi.fn(), exportMemories: vi.fn(), listMemories: vi.fn(),
  memoryToolDisabledReason: vi.fn(), saveMemory: vi.fn(), searchMemories: vi.fn(), semanticMemoryStatus: vi.fn(),
}))
vi.mock('../handlers/settings', () => ({ loadRuntimeSettings: vi.fn(async () => ({})) }))
vi.mock('../localModels', () => ({ ensureSemanticEmbeddingInBackground: vi.fn(), semanticLoadNoticeForUi: vi.fn() }))
vi.mock('../../src/lib/memorySettings', () => ({ normalizeMemorySettings: vi.fn(() => ({})) }))

import { createCheckpoint, finalizeCheckpoint } from '../checkpointStore'
import { registerWorkspaceStateHandlers } from '../handlers/workspaceState'

let root: string
let otherRoot: string
let activeWorkspace: string | null | undefined

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-restore-root-'))
  otherRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-restore-other-'))
  mocks.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-restore-profile-'))
  mocks.handlers.clear()
  activeWorkspace = root
  registerWorkspaceStateHandlers(() => activeWorkspace)
})

afterEach(() => {
  for (const dir of [root, otherRoot, mocks.userData]) fs.rmSync(dir, { recursive: true, force: true })
})

async function makeCheckpoint(fileName: string) {
  const store = path.join(mocks.userData, 'checkpoints')
  const file = path.join(root, fileName)
  fs.writeFileSync(file, 'before')
  const checkpoint = await createCheckpoint(store, {
    sessionId: 'guard-session', workspace: root, label: `Edit ${fileName}`, paths: [file],
  })
  fs.writeFileSync(file, 'agent result')
  await finalizeCheckpoint(store, checkpoint!)
  return { file, checkpoint: checkpoint! }
}

describe('checkpoints:restore main-process workspace guard', () => {
  it('refuses when no main-process active workspace is open', async () => {
    const { file, checkpoint } = await makeCheckpoint('no-workspace.txt')
    const restore = mocks.handlers.get('checkpoints:restore')!

    activeWorkspace = undefined
    expect(await restore({}, 'guard-session', checkpoint.id, root)).toMatchObject({ error: expect.stringMatching(/open a workspace first/i) })
    activeWorkspace = null
    expect(await restore({}, 'guard-session', checkpoint.id, root)).toMatchObject({ error: expect.stringMatching(/open a workspace first/i) })
    activeWorkspace = ''
    expect(await restore({}, 'guard-session', checkpoint.id, root)).toMatchObject({ error: expect.stringMatching(/open a workspace first/i) })

    expect(fs.readFileSync(file, 'utf-8')).toBe('agent result')
  })

  it('ignores a renderer-supplied workspace path', async () => {
    const { file, checkpoint } = await makeCheckpoint('spoofed.txt')
    const restore = mocks.handlers.get('checkpoints:restore')!

    // Main has another workspace open. A renderer that claims the checkpoint workspace is refused.
    activeWorkspace = otherRoot
    const refused = await restore({}, 'guard-session', checkpoint.id, root)
    expect(refused).toMatchObject({ error: expect.stringMatching(/another workspace/i) })
    expect(fs.readFileSync(file, 'utf-8')).toBe('agent result')

    // Main has the checkpoint workspace open. A mismatched renderer argument is ignored.
    activeWorkspace = root
    const restored = await restore({}, 'guard-session', checkpoint.id, otherRoot)
    expect(restored).toMatchObject({ success: true, restored: ['spoofed.txt'] })
    expect(fs.readFileSync(file, 'utf-8')).toBe('before')
  })
})
