// @vitest-environment node
/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Multi-root workspace coverage (#92): path guard, root model, persistence,
 * legacy migration, search/tree across roots, agent writes, and diff mentions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  userData: '',
  showMessageBox: vi.fn(async (..._args: any[]): Promise<{ response: number }> => ({ response: 1 })),
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: any[]) => any) => { mocks.handlers.set(channel, fn) },
    removeHandler: () => {},
    on: () => {},
  },
  app: { getPath: () => mocks.userData, getAppPath: () => mocks.userData, isPackaged: false },
  BrowserWindow: class {
    static fromWebContents() { return null }
    static getAllWindows() { return [] }
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showMessageBox: (...args: any[]) => mocks.showMessageBox(...args),
  },
  nativeImage: {},
  safeStorage: { isEncryptionAvailable: () => false },
  shell: {},
}))

vi.mock('../handlers/settings', () => ({
  loadRuntimeSettings: async () => ({
    permissionMode: 'auto',
    restrictedCommandMode: false,
    browserToolEnabled: false,
    commandAllowlist: [],
    neverRunCommands: [],
    terminalSandboxMode: 'off',
  }),
}))

vi.mock('../handlers/git', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../handlers/git')>()
  return actual
})

import {
  addRoot,
  canonicalRootPath,
  createWorkspaceFromPath,
  MAX_WORKSPACE_ROOTS,
  parseWorkspaceRecord,
  pathKey,
  removeRoot,
  resolveAgentPath,
  resolveInWorkspace,
  serializeWorkspace,
  WORKSPACE_SCHEMA_VERSION,
  type Workspace,
} from '../lib/multiRoot'
import { WorkspaceStore } from '../lib/workspaceStore'
import { registerWorkspaceHandlers } from '../handlers/workspace'
import { registerFsHandlers } from '../handlers/fs'
import { registerToolHandlers } from '../handlers/tools'
import { gitDiffForMention, registerGitHandlers } from '../handlers/git'
import { searchWorkspaceFiles } from '../lib/workspaceSearch'
import { resolveContextMentions } from '../mentions'

const cleanups: string[] = []
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanups.push(dir)
  return dir
}

async function workspaceWithTwoRoots() {
  const parent = tempDir('pit-mr-parent-')
  const alpha = path.join(parent, 'alpha')
  const beta = path.join(parent, 'beta')
  fs.mkdirSync(alpha, { recursive: true })
  fs.mkdirSync(beta, { recursive: true })
  const single = createWorkspaceFromPath(alpha)
  const added = await addRoot(single, beta)
  if (!added.ok) throw new Error(added.error)
  return { parent, alpha, beta, workspace: added.workspace, roots: added.workspace.roots }
}

async function spawnSleeper(): Promise<{ pid: number; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  if (!child.pid) throw new Error('child process did not start')
  let exited = false
  const exit = new Promise<void>((resolve) => child.once('exit', () => { exited = true; resolve() }))
  return {
    pid: child.pid,
    stop: async () => {
      if (!exited) child.kill()
      await exit
    },
  }
}

function trySymlink(target: string, link: string): boolean {
  try {
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
    return true
  } catch {
    return false
  }
}

afterEach(() => {
  mocks.showMessageBox.mockReset()
  mocks.showMessageBox.mockImplementation(async () => ({ response: 1 }))
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('multi-root workspace model (#92)', () => {
  it('creates a one-root workspace from a legacy path without changing the path', () => {
    const dir = tempDir('pit-mr-single-')
    const workspace = createWorkspaceFromPath(dir)
    expect(workspace.roots).toHaveLength(1)
    expect(pathKey(workspace.roots[0].path)).toBe(pathKey(dir))
    expect(workspace.primaryRootId).toBe(workspace.roots[0].id)
    expect(workspace.roots[0].name).toBe(path.basename(dir))
  })

  it('adds a second root and rejects duplicates, nested roots, and containing roots by name', async () => {
    const { parent, alpha, beta, workspace } = await workspaceWithTwoRoots()
    expect(workspace.roots.map((root) => pathKey(root.path))).toEqual([pathKey(alpha), pathKey(beta)])

    const duplicate = await addRoot(workspace, beta)
    expect(duplicate.ok).toBe(false)
    if (!duplicate.ok) expect(duplicate.error).toContain('already a workspace root')

    if (process.platform === 'win32') {
      const caseVariant = await addRoot(workspace, beta.toUpperCase())
      expect(caseVariant.ok).toBe(false)
    }

    const inner = path.join(beta, 'nested')
    fs.mkdirSync(inner, { recursive: true })
    const nestedResult = await addRoot(workspace, inner)
    expect(nestedResult.ok).toBe(false)
    if (!nestedResult.ok) expect(nestedResult.error).toContain('is inside existing root beta')

    const outerParent = path.join(parent, 'outer')
    const child = path.join(outerParent, 'child')
    fs.mkdirSync(child, { recursive: true })
    const outerSingle = createWorkspaceFromPath(outerParent)
    const containing = await addRoot(outerSingle, child)
    expect(containing.ok).toBe(false)
    if (!containing.ok) expect(containing.error).toContain('is inside existing root outer')

    const parentWorkspace = createWorkspaceFromPath(child)
    const parentResult = await addRoot(parentWorkspace, outerParent)
    expect(parentResult.ok).toBe(false)
    if (!parentResult.ok) expect(parentResult.error).toContain('contains existing root')
  })

  it('rejects a drive or filesystem root', async () => {
    const rootPath = process.platform === 'win32' ? `${process.env.SystemDrive || 'C:'}\\` : '/'
    const result = await canonicalRootPath(rootPath)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('drive or filesystem root')
  })

  it('caps the workspace at 10 roots', async () => {
    const base = tempDir('pit-mr-cap-')
    let workspace: Workspace = createWorkspaceFromPath(path.join(base, 'root-0'))
    for (let index = 1; index < MAX_WORKSPACE_ROOTS; index++) {
      const dir = path.join(base, `root-${index}`)
      fs.mkdirSync(dir, { recursive: true })
      const added = await addRoot(workspace, dir)
      expect(added.ok).toBe(true)
      if (added.ok) workspace = added.workspace
    }
    const extra = path.join(base, 'root-extra')
    fs.mkdirSync(extra, { recursive: true })
    const overflow = await addRoot(workspace, extra)
    expect(overflow.ok).toBe(false)
    if (!overflow.ok) expect(overflow.error).toContain('at most 10 roots')
  })

  it('refuses to remove the last root and refuses removed roots afterwards', async () => {
    const { workspace, beta, roots } = await workspaceWithTwoRoots()
    const single = createWorkspaceFromPath(beta)
    const last = removeRoot(single, single.roots[0].id)
    expect(last.ok).toBe(false)

    const removed = removeRoot(workspace, roots[1].id)
    expect(removed.ok).toBe(true)
    if (!removed.ok) return
    expect(removed.workspace.roots).toHaveLength(1)
    const hit = await resolveInWorkspace(path.join(beta, 'file.txt'), removed.workspace.roots)
    expect('error' in hit).toBe(true)
  })
})

describe('resolveInWorkspace guard (#92)', () => {
  it('accepts each root and rejects paths outside all roots', async () => {
    const { parent, alpha, beta } = await workspaceWithTwoRoots()
    fs.writeFileSync(path.join(alpha, 'a.txt'), 'a')
    fs.writeFileSync(path.join(beta, 'b.txt'), 'b')
    const roots = (createWorkspaceFromPath(alpha)).roots
    const two = (await addRoot({ ...createWorkspaceFromPath(alpha), roots, primaryRootId: roots[0].id }, beta))
    expect(two.ok).toBe(true)
    if (!two.ok) return
    const hitA = await resolveInWorkspace(path.join(alpha, 'a.txt'), two.workspace.roots)
    const hitB = await resolveInWorkspace(path.join(beta, 'b.txt'), two.workspace.roots)
    expect('root' in hitA && hitA.root.name).toBe('alpha')
    expect('root' in hitB && hitB.root.name).toBe('beta')
    expect('root' in hitB && hitB.rel).toBe('b.txt')

    const outside = path.join(parent, 'outside.txt')
    const miss = await resolveInWorkspace(outside, two.workspace.roots)
    expect('error' in miss && miss.code).toBe('OUTSIDE_WORKSPACE')
  })

  it('rejects the sibling-prefix trick (D:\\a vs D:\\ab)', async () => {
    const parent = tempDir('pit-mr-prefix-')
    const a = path.join(parent, 'a')
    const ab = path.join(parent, 'ab')
    fs.mkdirSync(a)
    fs.mkdirSync(ab)
    fs.writeFileSync(path.join(ab, 'secret.txt'), 'secret')
    const hit = await resolveInWorkspace(path.join(ab, 'secret.txt'), [a])
    expect('error' in hit).toBe(true)
  })

  it('rejects .. traversal out of a root', async () => {
    const { parent, alpha, roots } = await workspaceWithTwoRoots()
    const outside = path.join(parent, 'escape.txt')
    fs.writeFileSync(outside, 'x')
    const hit = await resolveInWorkspace(path.join(alpha, '..', 'escape.txt'), roots)
    expect('error' in hit).toBe(true)
    expect('error' in (await resolveInWorkspace(outside, roots))).toBe(true)
  })

  const symlinkProbe = (() => {
    const root = tempDir('pit-mr-sym-probe-')
    const outside = tempDir('pit-mr-sym-out-')
    const ok = trySymlink(outside, path.join(root, 'escape'))
    return ok
  })()

  ;(symlinkProbe ? it : it.skip)('rejects a symlink/junction escape into an outside directory', async () => {
    const root = tempDir('pit-mr-sym-')
    const outside = tempDir('pit-mr-sym-target-')
    fs.symlinkSync(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    fs.writeFileSync(path.join(outside, 'leak.txt'), 'leak')
    const hit = await resolveInWorkspace(path.join(root, 'escape', 'leak.txt'), [root])
    expect('error' in hit).toBe(true)
  })
})

describe('agent relative paths across roots (#92)', () => {
  it('resolves "<rootName>/rel" to that root, plain paths to the primary root, and rejects ambiguous names', async () => {
    const { alpha, beta } = await workspaceWithTwoRoots()
    const workspace = (await addRoot(createWorkspaceFromPath(alpha), beta)) as { ok: true; workspace: Workspace }
    const roots = workspace.workspace.roots
    const primaryRootId = workspace.workspace.primaryRootId
    const inBeta = await resolveAgentPath('beta/src/file.ts', roots, primaryRootId)
    expect(inBeta.ok).toBe(true)
    if (inBeta.ok) {
      expect(pathKey(inBeta.root.path)).toBe(pathKey(beta))
      expect(inBeta.rel).toBe('src/file.ts')
    }
    const inPrimary = await resolveAgentPath('README.md', roots, primaryRootId)
    expect(inPrimary.ok && pathKey(inPrimary.root.path)).toBe(pathKey(alpha))
    const escape = await resolveAgentPath('beta/../alpha/file.ts', roots, primaryRootId)
    expect(escape.ok && pathKey(escape.root.path)).toBe(pathKey(alpha))

    const parent = tempDir('pit-mr-ambiguous-')
    const one = path.join(parent, 'one', 'shared')
    const two = path.join(parent, 'two', 'shared')
    fs.mkdirSync(one, { recursive: true })
    fs.mkdirSync(two, { recursive: true })
    const base = createWorkspaceFromPath(one)
    const added = await addRoot(base, two)
    expect(added.ok).toBe(true)
    if (!added.ok) return
    const ambiguous = await resolveAgentPath('shared/file.ts', added.workspace.roots, added.workspace.primaryRootId)
    expect(ambiguous.ok).toBe(false)
    if (!ambiguous.ok) expect(ambiguous.code).toBe('AMBIGUOUS_ROOT')
  })
})

describe('stored root validation and shadowed root names (#92)', () => {
  it('loads a tampered workspace.json read-only when a root is a drive or filesystem root, and keeps the file', async () => {
    const base = tempDir('pit-mr-tamper-fs-')
    const legacy = path.join(base, 'legacy')
    fs.mkdirSync(legacy)
    const file = path.join(base, 'workspace.json')
    const badRoot = process.platform === 'win32' ? `${process.env.SystemDrive || 'C:'}\\` : '/'
    const bytes = JSON.stringify({
      schemaVersion: WORKSPACE_SCHEMA_VERSION,
      workspace: {
        id: 'ws-tampered',
        primaryRootId: 'root-1',
        roots: [
          { id: 'root-1', path: legacy, name: 'legacy' },
          { id: 'root-2', path: badRoot, name: 'bad' },
        ],
      },
    }, null, 2)
    fs.writeFileSync(file, bytes)

    const store = new WorkspaceStore(file)
    await store.load(legacy)
    expect(store.isCorrupt()).toBe(true)
    expect(store.corruptReason()).toContain('drive or filesystem root')
    expect(store.corruptReason()).toContain(badRoot)
    expect(store.roots()).toHaveLength(1)

    const second = path.join(base, 'second')
    fs.mkdirSync(second)
    const added = await store.addRoot(second)
    expect(added.ok).toBe(false)
    if (!added.ok) {
      expect(added.error).toContain('corrupt')
      expect(added.error).toContain(badRoot)
    }
    expect(fs.readFileSync(file, 'utf-8')).toBe(bytes)
  })

  it('loads a tampered workspace.json read-only for a nested root, a duplicate root, and more than 10 roots', async () => {
    const base = tempDir('pit-mr-tamper-tree-')
    const parent = path.join(base, 'parent')
    const nested = path.join(parent, 'nested')
    fs.mkdirSync(nested, { recursive: true })
    const file = path.join(base, 'workspace.json')
    const writeRecord = (roots: Array<{ id: string; path: string; name: string }>) => JSON.stringify({
      schemaVersion: WORKSPACE_SCHEMA_VERSION,
      workspace: { id: 'ws-tampered', primaryRootId: roots[0].id, roots },
    }, null, 2)

    const nestedBytes = writeRecord([
      { id: 'root-1', path: parent, name: 'parent' },
      { id: 'root-2', path: nested, name: 'nested' },
    ])
    fs.writeFileSync(file, nestedBytes)
    const nestedStore = new WorkspaceStore(file)
    await nestedStore.load()
    expect(nestedStore.isCorrupt()).toBe(true)
    expect(nestedStore.corruptReason()).toContain(nested.replace(/\\/g, '\\'))
    expect(nestedStore.corruptReason()).toContain('is inside root')
    expect(nestedStore.get()).toBeNull()
    const nestedAdd = await nestedStore.addRoot(parent)
    expect(nestedAdd.ok).toBe(false)
    expect(fs.readFileSync(file, 'utf-8')).toBe(nestedBytes)

    const other = path.join(base, 'other')
    fs.mkdirSync(other)
    const dupBytes = writeRecord([
      { id: 'root-1', path: parent, name: 'parent' },
      { id: 'root-2', path: path.join(parent, '.', ''), name: 'parent-again' },
    ])
    fs.writeFileSync(file, dupBytes)
    const dupStore = new WorkspaceStore(file)
    await dupStore.load()
    expect(dupStore.isCorrupt()).toBe(true)
    expect(dupStore.corruptReason()).toContain('duplicate of root')
    expect(fs.readFileSync(file, 'utf-8')).toBe(dupBytes)

    const manyRoots = Array.from({ length: MAX_WORKSPACE_ROOTS + 1 }, (_, index) => {
      const dir = path.join(base, `many-${index}`)
      fs.mkdirSync(dir, { recursive: true })
      return { id: `root-${index + 1}`, path: dir, name: `many-${index}` }
    })
    const manyBytes = writeRecord(manyRoots)
    fs.writeFileSync(file, manyBytes)
    const manyStore = new WorkspaceStore(file)
    await manyStore.load()
    expect(manyStore.isCorrupt()).toBe(true)
    expect(manyStore.corruptReason()).toContain('at most 10 roots')
    expect(manyStore.corruptReason()).toContain(manyRoots[MAX_WORKSPACE_ROOTS].path)
    expect(fs.readFileSync(file, 'utf-8')).toBe(manyBytes)
  })

  it('keeps a missing root on disk as unavailable and the guard refuses its paths without crashing', async () => {
    const base = tempDir('pit-mr-missing-')
    const alpha = path.join(base, 'alpha')
    const gone = path.join(base, 'gone')
    fs.mkdirSync(alpha)
    fs.mkdirSync(gone)
    fs.writeFileSync(path.join(gone, 'old.txt'), 'old')
    const file = path.join(base, 'workspace.json')
    const store = new WorkspaceStore(file)
    await store.load()
    const alphaSingle = createWorkspaceFromPath(alpha)
    const added = await addRoot(alphaSingle, gone)
    expect(added.ok).toBe(true)
    fs.rmSync(gone, { recursive: true, force: true })
    fs.writeFileSync(file, serializeWorkspace((added as { ok: true; workspace: Workspace }).workspace))

    const reloaded = new WorkspaceStore(file)
    const loaded = await reloaded.load()
    expect(reloaded.isCorrupt()).toBe(false)
    expect(loaded?.roots).toHaveLength(2)
    const goneRoot = loaded!.roots.find((root) => pathKey(root.path) === pathKey(gone))
    expect(goneRoot?.available).toBe(false)
    const alphaRoot = loaded!.roots.find((root) => pathKey(root.path) === pathKey(alpha))
    expect(alphaRoot?.available).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf-8')).workspace.roots[0].available).toBeUndefined()

    const hit = await resolveInWorkspace(path.join(gone, 'old.txt'), loaded!.roots)
    expect('error' in hit).toBe(true)
    const rel = await resolveAgentPath('gone/old.txt', loaded!.roots, loaded!.primaryRootId)
    expect(rel.ok).toBe(false)
    const inside = await resolveInWorkspace(path.join(alpha, 'ok.txt'), loaded!.roots)
    expect('root' in inside).toBe(true)
  })

  it('rejects a shadowed root name with AMBIGUOUS_ROOT and still resolves explicit primary and primary-name paths', async () => {
    const { alpha, beta } = await workspaceWithTwoRoots()
    fs.mkdirSync(path.join(alpha, 'beta'), { recursive: true })
    fs.writeFileSync(path.join(alpha, 'beta', 'file.ts'), 'primary copy')
    fs.writeFileSync(path.join(beta, 'file.ts'), 'beta copy')
    fs.mkdirSync(path.join(alpha, 'src'), { recursive: true })
    fs.writeFileSync(path.join(alpha, 'src', 'x.ts'), 'x')
    const added = await addRoot(createWorkspaceFromPath(alpha), beta)
    expect(added.ok).toBe(true)
    if (!added.ok) return
    const { roots, primaryRootId } = added.workspace

    const shadowed = await resolveAgentPath('beta/file.ts', roots, primaryRootId)
    expect(shadowed.ok).toBe(false)
    if (!shadowed.ok) {
      expect(shadowed.code).toBe('AMBIGUOUS_ROOT')
      expect(shadowed.error).toContain(`Use ${path.basename(alpha)}/...`)
      expect(shadowed.error).toContain('or an absolute path')
    }

    const explicitPrimary = await resolveAgentPath(`${path.basename(alpha)}/src/x.ts`, roots, primaryRootId)
    expect(explicitPrimary.ok).toBe(true)
    if (explicitPrimary.ok) {
      expect(pathKey(explicitPrimary.root.path)).toBe(pathKey(alpha))
      expect(explicitPrimary.rel).toBe('src/x.ts')
    }

    const plainPrimary = await resolveAgentPath('src/x.ts', roots, primaryRootId)
    expect(plainPrimary.ok).toBe(true)
    if (plainPrimary.ok) {
      expect(pathKey(plainPrimary.root.path)).toBe(pathKey(alpha))
      expect(plainPrimary.rel).toBe('src/x.ts')
    }

    const explicitPrimaryShadow = await resolveAgentPath(`${path.basename(alpha)}/beta/file.ts`, roots, primaryRootId)
    expect(explicitPrimaryShadow.ok).toBe(true)
    if (explicitPrimaryShadow.ok) {
      expect(pathKey(explicitPrimaryShadow.root.path)).toBe(pathKey(alpha))
      expect(explicitPrimaryShadow.rel).toBe('beta/file.ts')
    }

    const inBeta = await resolveAgentPath('beta/file.ts', roots, primaryRootId)
    expect(inBeta.ok).toBe(false)
  })
})

describe('workspace persistence (#92)', () => {
  it('loads a legacy single-path workspace as one root, persists roots, and reloads them', async () => {
    const base = tempDir('pit-mr-store-')
    const legacy = path.join(base, 'legacy')
    const second = path.join(base, 'second')
    fs.mkdirSync(legacy)
    fs.mkdirSync(second)
    const file = path.join(base, 'workspace.json')

    const store = new WorkspaceStore(file)
    const loaded = await store.load(legacy)
    expect(loaded?.roots).toHaveLength(1)
    expect(pathKey(loaded!.roots[0].path)).toBe(pathKey(legacy))
    expect(store.primaryPath()).toBeTruthy()

    const added = await store.addRoot(second)
    expect(added.ok).toBe(true)
    const persisted = JSON.parse(fs.readFileSync(file, 'utf-8'))
    expect(persisted.schemaVersion).toBe(WORKSPACE_SCHEMA_VERSION)
    expect(persisted.workspace.roots).toHaveLength(2)

    const reloaded = new WorkspaceStore(file)
    const again = await reloaded.load(legacy)
    expect(again?.roots.map((root) => pathKey(root.path))).toEqual([pathKey(legacy), pathKey(second)])
    expect(parseWorkspaceRecord(persisted)?.roots).toHaveLength(2)
    expect(serializeWorkspace(again!)).toContain(`"schemaVersion": ${WORKSPACE_SCHEMA_VERSION}`)

    const removed = await reloaded.removeRoot(again!.roots[1].id)
    expect(removed.ok).toBe(true)
    const afterRemove = new WorkspaceStore(file)
    await afterRemove.load(legacy)
    expect(afterRemove.roots()).toHaveLength(1)
  })

  it('never overwrites a corrupt workspace file', async () => {
    const base = tempDir('pit-mr-corrupt-')
    const legacy = path.join(base, 'legacy')
    const second = path.join(base, 'second')
    fs.mkdirSync(legacy)
    fs.mkdirSync(second)
    const file = path.join(base, 'workspace.json')
    const corruptBytes = '{ not valid json'
    fs.writeFileSync(file, corruptBytes)

    const store = new WorkspaceStore(file)
    const loaded = await store.load(legacy)
    expect(store.isCorrupt()).toBe(true)
    expect(loaded?.roots).toHaveLength(1)

    const added = await store.addRoot(second)
    expect(added.ok).toBe(false)
    if (!added.ok) expect(added.error).toContain('corrupt')
    expect(fs.readFileSync(file, 'utf-8')).toBe(corruptBytes)
    expect(store.roots()).toHaveLength(1)
  })

  it('keeps a last-known-good workspace.json.bak and loads it when workspace.json is corrupt', async () => {
    const base = tempDir('pit-mr-backup-')
    const legacy = path.join(base, 'legacy')
    const second = path.join(base, 'second')
    const third = path.join(base, 'third')
    for (const dir of [legacy, second, third]) fs.mkdirSync(dir)
    const file = path.join(base, 'workspace.json')
    const backup = `${file}.bak`

    const store = new WorkspaceStore(file)
    await store.load(legacy)
    const added = await store.addRoot(second)
    if (!added.ok) throw new Error(added.error)
    expect(fs.existsSync(backup)).toBe(true)
    expect(parseWorkspaceRecord(JSON.parse(fs.readFileSync(backup, 'utf-8')))?.roots).toHaveLength(2)

    const removed = await store.removeRoot(added.workspace.roots[1].id)
    expect(removed.ok).toBe(true)
    expect(parseWorkspaceRecord(JSON.parse(fs.readFileSync(file, 'utf-8')))?.roots).toHaveLength(1)
    const lastGood = fs.readFileSync(backup, 'utf-8')
    expect(parseWorkspaceRecord(JSON.parse(lastGood))?.roots).toHaveLength(2)

    const corruptBytes = '{ broken json'
    fs.writeFileSync(file, corruptBytes)
    const reloaded = new WorkspaceStore(file)
    const loaded = await reloaded.load(legacy)
    expect(reloaded.isCorrupt()).toBe(false)
    expect(loaded?.roots.map((root) => pathKey(root.path))).toEqual([pathKey(legacy), pathKey(second)])
    expect(fs.readFileSync(file, 'utf-8')).toBe(corruptBytes)

    const addedAgain = await reloaded.addRoot(third)
    expect(addedAgain.ok).toBe(true)
    expect(fs.readFileSync(backup, 'utf-8')).toBe(lastGood)
    expect(parseWorkspaceRecord(JSON.parse(fs.readFileSync(file, 'utf-8')))?.roots).toHaveLength(3)
  })

  it('marks corrupt when both workspace.json and its .bak are invalid, and recovery writes a fresh .bak', async () => {
    const base = tempDir('pit-mr-backup-bad-')
    const legacy = path.join(base, 'legacy')
    fs.mkdirSync(legacy)
    const file = path.join(base, 'workspace.json')
    const backup = `${file}.bak`
    const corruptBytes = 'not json'
    const badBackupBytes = '{"schemaVersion": 99}'
    fs.writeFileSync(file, corruptBytes)
    fs.writeFileSync(backup, badBackupBytes)

    const store = new WorkspaceStore(file)
    const loaded = await store.load(legacy)
    expect(store.isCorrupt()).toBe(true)
    expect(loaded?.roots).toHaveLength(1)
    expect(fs.readFileSync(file, 'utf-8')).toBe(corruptBytes)
    expect(fs.readFileSync(backup, 'utf-8')).toBe(badBackupBytes)

    const recovered = await store.recoverCorrupt()
    expect(recovered.ok).toBe(true)
    if (!recovered.ok) return
    expect(store.isCorrupt()).toBe(false)
    expect(fs.readFileSync(backup, 'utf-8')).not.toBe(badBackupBytes)
    expect(parseWorkspaceRecord(JSON.parse(fs.readFileSync(backup, 'utf-8')))?.roots).toHaveLength(1)
  })

  it('recovers from a corrupt workspace.json by keeping the bad file as a backup and writing the fallback workspace', async () => {
    const base = tempDir('pit-mr-recover-')
    const legacy = path.join(base, 'legacy')
    const second = path.join(base, 'second')
    fs.mkdirSync(legacy)
    fs.mkdirSync(second)
    const file = path.join(base, 'workspace.json')
    const corruptBytes = '{ not valid json'
    fs.writeFileSync(file, corruptBytes)

    const store = new WorkspaceStore(file)
    await store.load(legacy)
    expect(store.isCorrupt()).toBe(true)
    expect(store.roots()).toHaveLength(1)

    const recovered = await store.recoverCorrupt()
    expect(recovered.ok).toBe(true)
    if (!recovered.ok) return
    expect(recovered.backupPath).toContain('.corrupt-')
    expect(recovered.backupPath.endsWith('.bak')).toBe(true)
    expect(fs.readFileSync(recovered.backupPath, 'utf-8')).toBe(corruptBytes)
    expect(store.isCorrupt()).toBe(false)
    expect(store.corruptReason()).toBe('')
    expect(parseWorkspaceRecord(JSON.parse(fs.readFileSync(file, 'utf-8')))?.roots).toHaveLength(1)

    const added = await store.addRoot(second)
    expect(added.ok).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf-8')).workspace.roots).toHaveLength(2)
  })

  it('recovers a corrupt workspace.json with no fallback by removing the bad file after the backup', async () => {
    const base = tempDir('pit-mr-recover-empty-')
    const file = path.join(base, 'workspace.json')
    const corruptBytes = 'not json at all'
    fs.writeFileSync(file, corruptBytes)

    const store = new WorkspaceStore(file)
    await store.load()
    expect(store.get()).toBeNull()
    expect(store.isCorrupt()).toBe(true)

    const recovered = await store.recoverCorrupt()
    expect(recovered.ok).toBe(true)
    if (!recovered.ok) return
    expect(fs.readFileSync(recovered.backupPath, 'utf-8')).toBe(corruptBytes)
    expect(fs.existsSync(file)).toBe(false)
    expect(store.isCorrupt()).toBe(false)

    const folder = path.join(base, 'fresh')
    fs.mkdirSync(folder)
    const opened = await store.openSingle(folder)
    expect(opened.ok).toBe(true)
    expect(fs.existsSync(file)).toBe(true)
  })

  it('rejects recovery when workspace.json is not corrupt', async () => {
    const base = tempDir('pit-mr-recover-clean-')
    const file = path.join(base, 'workspace.json')
    const store = new WorkspaceStore(file)
    await store.load()
    const recovered = await store.recoverCorrupt()
    expect(recovered.ok).toBe(false)
    if (!recovered.ok) expect(recovered.error).toContain('not corrupt')
  })

  it('refreshes root availability in workspace:get and returns it from workspace:removeRoot', async () => {
    mocks.handlers.clear()
    const base = tempDir('pit-mr-ipc-unavailable-')
    const alpha = path.join(base, 'alpha')
    const beta = path.join(base, 'beta')
    fs.mkdirSync(alpha)
    fs.mkdirSync(beta)
    const file = path.join(base, 'workspace.json')
    const writer = new WorkspaceStore(file)
    await writer.load(alpha)
    expect((await writer.addRoot(beta)).ok).toBe(true)

    const store = new WorkspaceStore(file)
    await store.load()
    expect(store.rootModels().map((root) => [root.name, root.available])).toEqual([['alpha', true], ['beta', true]])
    fs.rmSync(beta, { recursive: true, force: true })
    registerWorkspaceHandlers({
      getMainWindow: () => null,
      store,
      rememberRoot: async () => {},
      broadcast: () => {},
    })
    const snapshot = await mocks.handlers.get('workspace:get')!()
    expect(snapshot.workspace.roots.map((root: { name: string; available?: boolean }) => [root.name, root.available])).toEqual([['alpha', true], ['beta', false]])

    const removed = await mocks.handlers.get('workspace:removeRoot')!(null, store.rootModels()[0].id)
    expect(removed.error).toBeUndefined()
    expect(removed.workspace.roots).toHaveLength(1)
    expect(removed.workspace.roots[0].name).toBe('beta')
    expect(removed.workspace.roots[0].available).toBe(false)
  })

  it('exposes the recovery action through workspace:recoverCorrupt and broadcasts the new state', async () => {
    mocks.handlers.clear()
    const base = tempDir('pit-mr-recover-ipc-')
    const legacy = path.join(base, 'legacy')
    fs.mkdirSync(legacy)
    const file = path.join(base, 'workspace.json')
    fs.writeFileSync(file, '{ bad json')
    const store = new WorkspaceStore(file)
    await store.load(legacy)
    expect(store.isCorrupt()).toBe(true)
    const broadcast = vi.fn()
    registerWorkspaceHandlers({
      getMainWindow: () => null,
      store,
      rememberRoot: async () => {},
      broadcast,
    })
    const recover = mocks.handlers.get('workspace:recoverCorrupt')!
    const result = await recover()
    expect(result.error).toBeUndefined()
    expect(String(result.backupPath)).toContain('.corrupt-')
    expect(store.isCorrupt()).toBe(false)
    expect(broadcast).toHaveBeenCalledTimes(1)
    const snapshot = await mocks.handlers.get('workspace:get')!()
    expect(snapshot.corrupt).toBe(false)
    expect(snapshot.workspace.roots).toHaveLength(1)
  })
})

describe('cross-root move and git guards (#92)', () => {
  beforeEach(() => {
    mocks.handlers.clear()
  })

  it('moves a file from one root to another and rejects moves outside all roots', async () => {
    const { parent, alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'move-me.txt')
    const destination = path.join(beta, 'moved.txt')
    fs.writeFileSync(source, 'payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.readFileSync(destination, 'utf-8')).toBe('payload')

    const outside = path.join(parent, 'outside.txt')
    expect((await rename(null, destination, outside)).error).toContain('outside the open workspace')
    expect(fs.existsSync(destination)).toBe(true)
    expect(fs.existsSync(outside)).toBe(false)

    fs.writeFileSync(outside, 'keep')
    expect((await rename(null, outside, path.join(alpha, 'back.txt'))).error).toContain('outside the open workspace')
    expect(fs.existsSync(outside)).toBe(true)
    expect(fs.existsSync(path.join(alpha, 'back.txt'))).toBe(false)
  })

  it('moves a file between roots when rename fails with EXDEV', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'drive-a.txt')
    const destination = path.join(beta, 'drive-b.txt')
    fs.writeFileSync(source, 'payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.readFileSync(destination, 'utf-8')).toBe('payload')
  })

  it('preserves file timestamps when moving across drives', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'timestamped.txt')
    const destination = path.join(beta, 'timestamped.txt')
    const oldTime = new Date('2020-01-02T03:04:05.000Z')
    fs.writeFileSync(source, 'payload')
    fs.utimesSync(source, oldTime, oldTime)
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.statSync(destination).mtimeMs).toBe(oldTime.getTime())
  })

  it('asks before replacing an existing destination file across drives and replaces it when accepted', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'source.txt')
    const destination = path.join(beta, 'destination.txt')
    fs.writeFileSync(source, 'new payload')
    fs.writeFileSync(destination, 'old payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(mocks.showMessageBox).toHaveBeenCalledTimes(1)
    const call = mocks.showMessageBox.mock.calls[0]
    const options = call[call.length - 1]
    expect(options.buttons).toEqual(['Replace', 'Cancel'])
    expect(options.cancelId).toBe(1)
    expect(options.message).toContain('destination.txt')
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.readFileSync(destination, 'utf-8')).toBe('new payload')
    expect(fs.readdirSync(beta)).toEqual(['destination.txt'])
  })

  it('asks before a same-drive file move replaces an existing file and replaces it when accepted', async () => {
    const { alpha, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'source.txt')
    const destination = path.join(alpha, 'destination.txt')
    fs.writeFileSync(source, 'new payload')
    fs.writeFileSync(destination, 'old payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })

    await expect(rename(null, source, destination)).resolves.toEqual({ success: true })

    expect(mocks.showMessageBox).toHaveBeenCalledTimes(1)
    const call = mocks.showMessageBox.mock.calls[0]
    const options = call[call.length - 1]
    expect(options.title).toBe('Replace file?')
    expect(options.buttons).toEqual(['Replace', 'Cancel'])
    expect(options.cancelId).toBe(1)
    expect(options.message).toContain('destination.txt')
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.readFileSync(destination, 'utf-8')).toBe('new payload')
    expect(fs.readdirSync(alpha).sort()).toEqual(['destination.txt'])
  })

  it('keeps both files when a same-drive file move replace is declined', async () => {
    const { alpha, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'source.txt')
    const destination = path.join(alpha, 'destination.txt')
    fs.writeFileSync(source, 'new payload')
    fs.writeFileSync(destination, 'old payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    mocks.showMessageBox.mockResolvedValueOnce({ response: 1 })

    await expect(rename(null, source, destination)).resolves.toEqual({ error: 'Move cancelled.', cancelled: true })

    expect(mocks.showMessageBox).toHaveBeenCalledTimes(1)
    expect(fs.readFileSync(source, 'utf-8')).toBe('new payload')
    expect(fs.readFileSync(destination, 'utf-8')).toBe('old payload')
    expect(fs.readdirSync(alpha).sort()).toEqual(['destination.txt', 'source.txt'])
  })

  it('keeps both files when the replace confirmation across drives is declined', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'source.txt')
    const destination = path.join(beta, 'destination.txt')
    fs.writeFileSync(source, 'new payload')
    fs.writeFileSync(destination, 'old payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    mocks.showMessageBox.mockResolvedValueOnce({ response: 1 })

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ error: 'Move cancelled.', cancelled: true })
    } finally {
      spy.mockRestore()
    }
    expect(mocks.showMessageBox).toHaveBeenCalledTimes(1)
    expect(fs.readFileSync(source, 'utf-8')).toBe('new payload')
    expect(fs.readFileSync(destination, 'utf-8')).toBe('old payload')
    expect(fs.readdirSync(alpha)).toEqual(['source.txt'])
    expect(fs.readdirSync(beta)).toEqual(['destination.txt'])
  })

  it('cancels a file replace from the banner while the confirm dialog is open and keeps both files', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'source.txt')
    const destination = path.join(beta, 'destination.txt')
    fs.writeFileSync(source, 'new payload')
    fs.writeFileSync(destination, 'old payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    const cancelRename = mocks.handlers.get('fs:cancelRename')!
    let answerDialog!: (value: { response: number }) => void
    let markDialogOpen!: () => void
    const dialogOpen = new Promise<void>((resolve) => { markDialogOpen = resolve })
    mocks.showMessageBox.mockImplementationOnce(() => {
      markDialogOpen()
      return new Promise((resolve) => { answerDialog = resolve })
    })
    const events: any[] = []
    const event = { sender: { send: (channel: string, payload: any) => { if (channel === 'fs:renameProgress') events.push(payload) } } }
    const move = rename(event, source, destination, 'move-replace-banner-cancel')
    await dialogOpen
    await expect(cancelRename(null, 'move-replace-banner-cancel')).resolves.toEqual({ success: true })
    answerDialog({ response: 0 })
    const result = await move
    expect(mocks.showMessageBox).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ error: 'Move cancelled.', cancelled: true })
    expect(fs.readFileSync(source, 'utf-8')).toBe('new payload')
    expect(fs.readFileSync(destination, 'utf-8')).toBe('old payload')
    expect(fs.readdirSync(beta)).toEqual(['destination.txt'])
    expect(events[events.length - 1]).toMatchObject({ operationId: 'move-replace-banner-cancel', phase: 'cancelled' })
  })

  it('removes leftover .pit-copy-* entries across workspace folders on startup and keeps a live instance temp', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const nested = path.join(alpha, 'src', 'deep')
    const staleFile = path.join(nested, `.pit-copy-${randomUUID()}`)
    const staleFolder = path.join(beta, `.pit-copy-${randomUUID()}`)
    const unrelated = path.join(nested, '.pit-copy-notes')
    const other = await spawnSleeper()
    try {
      const liveTemp = path.join(alpha, `.pit-copy-${other.pid}-${randomUUID()}`)
      fs.mkdirSync(nested, { recursive: true })
      fs.writeFileSync(staleFile, 'stale')
      fs.mkdirSync(staleFolder)
      fs.writeFileSync(path.join(staleFolder, 'partial.txt'), 'partial')
      fs.writeFileSync(unrelated, 'keep')
      fs.writeFileSync(liveTemp, 'live temp')
      registerFsHandlers(() => null, () => alpha, undefined, () => roots)

      const deadline = Date.now() + 5000
      while (Date.now() < deadline && (fs.existsSync(staleFile) || fs.existsSync(staleFolder))) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      expect(fs.existsSync(staleFile)).toBe(false)
      expect(fs.existsSync(staleFolder)).toBe(false)
      expect(fs.existsSync(liveTemp)).toBe(true)
      expect(fs.readFileSync(liveTemp, 'utf-8')).toBe('live temp')
      expect(fs.readFileSync(unrelated, 'utf-8')).toBe('keep')
    } finally {
      await other.stop().catch(() => {})
    }
  })

  it('keeps .pit-copy-* entries owned by another host in a shared folder', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'source.txt')
    const destination = path.join(beta, 'destination.txt')
    const otherHost = createHash('sha256').update('another-machine').digest('hex').slice(0, 12)
    const remoteTemp = path.join(beta, `.pit-copy-h${otherHost}-p999999-${randomUUID()}`)
    fs.writeFileSync(remoteTemp, 'remote temp')
    fs.writeFileSync(source, 'payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(fs.existsSync(remoteTemp)).toBe(true)
    expect(fs.readFileSync(remoteTemp, 'utf-8')).toBe('remote temp')
    expect(fs.readFileSync(destination, 'utf-8')).toBe('payload')
  })

  it('removes old .pit-copy-* entries owned by another host after the expiry age', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'source.txt')
    const destination = path.join(beta, 'destination.txt')
    const otherHost = createHash('sha256').update('another-machine').digest('hex').slice(0, 12)
    const oldRemote = path.join(beta, `.pit-copy-h${otherHost}-p999999-${randomUUID()}`)
    const freshRemote = path.join(beta, `.pit-copy-h${otherHost}-p999998-${randomUUID()}`)
    fs.writeFileSync(oldRemote, 'old remote temp')
    fs.writeFileSync(freshRemote, 'fresh remote temp')
    const oldTime = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    fs.utimesSync(oldRemote, oldTime, oldTime)
    fs.writeFileSync(source, 'payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(fs.existsSync(oldRemote)).toBe(false)
    expect(fs.existsSync(freshRemote)).toBe(true)
    expect(fs.readFileSync(freshRemote, 'utf-8')).toBe('fresh remote temp')
    expect(fs.readFileSync(destination, 'utf-8')).toBe('payload')
  })

  it('skips the temp path of another cross-drive move still running in this process', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const sourceA = path.join(alpha, 'source-a.txt')
    const destA = path.join(beta, 'dest-a.txt')
    const sourceB = path.join(alpha, 'source-b.txt')
    const destB = path.join(beta, 'dest-b.txt')
    fs.writeFileSync(sourceA, 'payload-a')
    fs.writeFileSync(sourceB, 'payload-b')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const originalRename = fs.promises.rename.bind(fs.promises)
    const originalOpen = fs.promises.open.bind(fs.promises)
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from: any, to: any) => {
      const sourcePath = path.resolve(String(from))
      if (sourcePath === path.resolve(sourceA) || sourcePath === path.resolve(sourceB)) {
        throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' })
      }
      return originalRename(from, to)
    })
    let releaseA!: () => void
    const gateA = new Promise<void>((resolve) => { releaseA = resolve })
    let markAInCopy!: () => void
    const aInCopy = new Promise<void>((resolve) => { markAInCopy = resolve })
    let tempA = ''
    let blockedA = false
    const openSpy = vi.spyOn(fs.promises, 'open').mockImplementation(async (file: any, flags: any, mode?: any) => {
      const targetPath = path.resolve(String(file))
      if (!blockedA && flags === 'w' && path.dirname(targetPath) === path.resolve(beta) && path.basename(targetPath).startsWith('.pit-copy-')) {
        blockedA = true
        tempA = targetPath
        fs.writeFileSync(tempA, 'partial-a')
        markAInCopy()
        await gateA
      }
      return originalOpen(file, flags, mode)
    })
    try {
      const moveA = rename(null, sourceA, destA)
      await aInCopy
      expect(tempA).not.toBe('')
      expect(fs.existsSync(tempA)).toBe(true)

      await expect(rename(null, sourceB, destB)).resolves.toEqual({ success: true })
      expect(fs.existsSync(tempA)).toBe(true)
      expect(fs.readFileSync(tempA, 'utf-8')).toBe('partial-a')

      releaseA()
      await expect(moveA).resolves.toEqual({ success: true })
      expect(fs.existsSync(tempA)).toBe(false)
      expect(fs.readFileSync(destA, 'utf-8')).toBe('payload-a')
      expect(fs.readFileSync(destB, 'utf-8')).toBe('payload-b')
      expect(fs.readdirSync(beta).sort()).toEqual(['dest-a.txt', 'dest-b.txt'])
    } finally {
      releaseA()
      openSpy.mockRestore()
      renameSpy.mockRestore()
    }
  })

  it('removes leftover .pit-copy-* entries from the destination folder before a cross-drive move', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'source.txt')
    const destination = path.join(beta, 'destination.txt')
    const staleFile = path.join(beta, `.pit-copy-${randomUUID()}`)
    const staleFolder = path.join(beta, `.pit-copy-${randomUUID()}`)
    const unrelated = path.join(beta, '.pit-copy-notes')
    fs.writeFileSync(source, 'payload')
    fs.writeFileSync(staleFile, 'stale')
    fs.mkdirSync(staleFolder)
    fs.writeFileSync(path.join(staleFolder, 'partial.txt'), 'partial')
    fs.writeFileSync(unrelated, 'keep')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(fs.existsSync(staleFile)).toBe(false)
    expect(fs.existsSync(staleFolder)).toBe(false)
    expect(fs.readFileSync(unrelated, 'utf-8')).toBe('keep')
    expect(fs.readFileSync(destination, 'utf-8')).toBe('payload')
    expect(fs.readdirSync(beta).sort()).toEqual(['.pit-copy-notes', 'destination.txt'])
  })

  it('keeps .pit-copy-* entries owned by another live process and removes them after it exits', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'source.txt')
    const destination = path.join(beta, 'destination.txt')
    const other = await spawnSleeper()
    try {
      const otherTemp = path.join(beta, `.pit-copy-${other.pid}-${randomUUID()}`)
      fs.writeFileSync(otherTemp, 'live temp')
      fs.writeFileSync(source, 'payload')
      registerFsHandlers(() => null, () => alpha, undefined, () => roots)
      const rename = mocks.handlers.get('fs:rename')!

      const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
      try {
        await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
      } finally {
        spy.mockRestore()
      }
      expect(fs.existsSync(otherTemp)).toBe(true)
      expect(fs.readFileSync(otherTemp, 'utf-8')).toBe('live temp')
      expect(fs.existsSync(destination)).toBe(true)

      await other.stop()
      const destinationAfterExit = path.join(beta, 'destination-2.txt')
      fs.writeFileSync(source, 'payload 2')
      const spy2 = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
      try {
        await expect(rename(null, source, destinationAfterExit)).resolves.toEqual({ success: true })
      } finally {
        spy2.mockRestore()
      }
      expect(fs.existsSync(otherTemp)).toBe(false)
    } finally {
      await other.stop().catch(() => {})
    }
  })

  it('moves a folder between roots when rename fails with EXDEV', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-a')
    const destination = path.join(beta, 'folder-b')
    fs.mkdirSync(path.join(source, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(source, 'top.txt'), 'top')
    fs.writeFileSync(path.join(source, 'nested', 'deep.txt'), 'deep')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.readFileSync(path.join(destination, 'top.txt'), 'utf-8')).toBe('top')
    expect(fs.readFileSync(path.join(destination, 'nested', 'deep.txt'), 'utf-8')).toBe('deep')
  })

  it('preserves folder and nested file timestamps when moving across drives', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-a')
    const destination = path.join(beta, 'folder-b')
    const folderTime = new Date('2021-02-03T04:05:06.000Z')
    const nestedTime = new Date('2022-03-04T05:06:07.000Z')
    const fileTime = new Date('2023-04-05T06:07:08.000Z')
    fs.mkdirSync(path.join(source, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(source, 'top.txt'), 'top')
    fs.writeFileSync(path.join(source, 'nested', 'deep.txt'), 'deep')
    fs.utimesSync(path.join(source, 'top.txt'), fileTime, fileTime)
    fs.utimesSync(path.join(source, 'nested', 'deep.txt'), nestedTime, nestedTime)
    fs.utimesSync(path.join(source, 'nested'), nestedTime, nestedTime)
    fs.utimesSync(source, folderTime, folderTime)
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.statSync(destination).mtimeMs).toBe(folderTime.getTime())
    expect(fs.statSync(path.join(destination, 'nested')).mtimeMs).toBe(nestedTime.getTime())
    expect(fs.statSync(path.join(destination, 'top.txt')).mtimeMs).toBe(fileTime.getTime())
    expect(fs.statSync(path.join(destination, 'nested', 'deep.txt')).mtimeMs).toBe(nestedTime.getTime())
  })

  it.skipIf(process.platform !== 'win32')('moves a path over 260 characters across drives or fails cleanly', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const deepParts = Array.from({ length: 8 }, (_, index) => `segment-${index}-${'x'.repeat(20)}`)
    const deepSourceDir = path.join(alpha, ...deepParts)
    const deepDestinationDir = path.join(beta, ...deepParts)
    const source = path.join(deepSourceDir, 'long-file.txt')
    const destination = path.join(deepDestinationDir, 'long-file.txt')
    fs.mkdirSync(path.toNamespacedPath(deepSourceDir), { recursive: true })
    fs.mkdirSync(path.toNamespacedPath(deepDestinationDir), { recursive: true })
    fs.writeFileSync(path.toNamespacedPath(source), 'long payload')
    expect(destination.length).toBeGreaterThan(260)
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    let result: any
    try {
      result = await rename(null, source, destination)
    } finally {
      spy.mockRestore()
    }
    const tempEntries = (dir: string) => fs.readdirSync(dir).filter((name) => name.startsWith('.pit-copy-'))
    if (result?.success === true) {
      expect(fs.existsSync(source)).toBe(false)
      expect(fs.readFileSync(destination, 'utf-8')).toBe('long payload')
      expect(tempEntries(deepDestinationDir)).toEqual([])
    } else {
      expect(typeof result.error).toBe('string')
      expect(result.error.length).toBeGreaterThan(0)
      expect(fs.existsSync(source)).toBe(true)
      expect(fs.existsSync(destination)).toBe(false)
      expect(tempEntries(deepDestinationDir)).toEqual([])
      expect(fs.readdirSync(beta)).toEqual([])
    }
  })

  it('asks before replacing an existing folder across drives and keeps both folders when declined', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-a')
    const destination = path.join(beta, 'folder-b')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'from-source.txt'), 'source')
    fs.mkdirSync(destination)
    fs.writeFileSync(path.join(destination, 'keep.txt'), 'keep')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    mocks.showMessageBox.mockResolvedValueOnce({ response: 1 })

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ error: 'Move cancelled.', cancelled: true })
    } finally {
      spy.mockRestore()
    }
    expect(mocks.showMessageBox).toHaveBeenCalledTimes(1)
    const call = mocks.showMessageBox.mock.calls[0]
    const options = call[call.length - 1]
    expect(options.title).toBe('Replace folder?')
    expect(options.buttons).toEqual(['Replace', 'Cancel'])
    expect(options.cancelId).toBe(1)
    expect(options.message).toContain('folder-b')
    expect(fs.existsSync(path.join(source, 'from-source.txt'))).toBe(true)
    expect(fs.readFileSync(path.join(destination, 'keep.txt'), 'utf-8')).toBe('keep')
    expect(fs.existsSync(path.join(destination, 'from-source.txt'))).toBe(false)
    expect(fs.readdirSync(beta)).toEqual(['folder-b'])
    expect(fs.readdirSync(destination)).toEqual(['keep.txt'])
  })

  it('replaces the existing destination folder across drives when accepted', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'existing-name')
    const destination = path.join(beta, 'existing-name')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'from-source.txt'), 'source')
    fs.mkdirSync(destination)
    fs.writeFileSync(path.join(destination, 'keep.txt'), 'keep')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(mocks.showMessageBox).toHaveBeenCalledTimes(1)
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.readdirSync(destination)).toEqual(['from-source.txt'])
    expect(fs.readFileSync(path.join(destination, 'from-source.txt'), 'utf-8')).toBe('source')
    expect(fs.readdirSync(beta)).toEqual(['existing-name'])
  })

  it('restores the existing destination folder when the replace rename fails across drives', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'replace-fail')
    const destination = path.join(beta, 'replace-fail')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'from-source.txt'), 'source')
    fs.mkdirSync(destination)
    fs.writeFileSync(path.join(destination, 'keep.txt'), 'keep')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })

    const originalRename = fs.promises.rename.bind(fs.promises)
    let moveTempToDestinationCalls = 0
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from: any, to: any) => {
      const fromPath = path.resolve(String(from))
      const toPath = path.resolve(String(to))
      if (fromPath === path.resolve(source) && toPath === path.resolve(destination)) {
        throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' })
      }
      if (path.basename(fromPath).startsWith('.pit-copy-') && toPath === path.resolve(destination)) {
        moveTempToDestinationCalls += 1
        throw new Error('final rename failed')
      }
      return originalRename(from, to)
    })
    try {
      const result = await rename(null, source, destination)
      expect(result.error).toContain('final rename failed')
    } finally {
      renameSpy.mockRestore()
    }
    expect(moveTempToDestinationCalls).toBe(1)
    expect(fs.readdirSync(beta)).toEqual(['replace-fail'])
    expect(fs.readdirSync(destination)).toEqual(['keep.txt'])
    expect(fs.readFileSync(path.join(destination, 'keep.txt'), 'utf-8')).toBe('keep')
    expect(fs.readdirSync(source)).toEqual(['from-source.txt'])
  })

  it('keeps the source folder and removes the temporary path when the cross-drive copy fails', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-a')
    const destination = path.join(beta, 'folder-b')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'top.txt'), 'top')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const originalOpen = fs.promises.open.bind(fs.promises)
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    let tempDest = ''
    const openSpy = vi.spyOn(fs.promises, 'open').mockImplementation(async (file: any, flags: any, mode?: any) => {
      const targetPath = path.resolve(String(file))
      if (flags === 'w' && targetPath.startsWith(path.join(path.resolve(beta), '.pit-copy-'))) {
        const relative = path.relative(path.resolve(beta), targetPath)
        tempDest = path.join(beta, relative.split(path.sep)[0])
        expect(path.dirname(tempDest)).toBe(beta)
        expect(tempDest).not.toBe(destination)
        expect(fs.existsSync(destination)).toBe(false)
        throw new Error('copy failed')
      }
      return originalOpen(file, flags, mode)
    })
    try {
      const result = await rename(null, source, destination)
      expect(result.error).toContain('copy failed')
    } finally {
      renameSpy.mockRestore()
      openSpy.mockRestore()
    }
    expect(fs.readFileSync(path.join(source, 'top.txt'), 'utf-8')).toBe('top')
    expect(fs.existsSync(destination)).toBe(false)
    expect(tempDest).not.toBe('')
    expect(fs.existsSync(tempDest)).toBe(false)
  })

  it('removes the temporary folder when a cross-drive copy fails with disk full', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-full')
    const destination = path.join(beta, 'folder-full')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'first.txt'), 'first')
    fs.writeFileSync(path.join(source, 'second.txt'), 'second payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const originalOpen = fs.promises.open.bind(fs.promises)
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    let tempRoot = ''
    let tempExistedAtFailure = false
    const openSpy = vi.spyOn(fs.promises, 'open').mockImplementation(async (file: any, flags: any, mode?: any) => {
      const targetPath = path.resolve(String(file))
      if (flags === 'w' && targetPath.startsWith(path.join(path.resolve(beta), '.pit-copy-'))) {
        const relative = path.relative(path.resolve(beta), targetPath)
        tempRoot = path.join(beta, relative.split(path.sep)[0])
        if (path.basename(targetPath) === 'second.txt') {
          tempExistedAtFailure = fs.existsSync(path.join(tempRoot, 'first.txt'))
          throw Object.assign(new Error('ENOSPC: no space left on device, open'), { code: 'ENOSPC' })
        }
      }
      return originalOpen(file, flags, mode)
    })
    try {
      const result = await rename(null, source, destination)
      expect(result.error).toContain('no space left on device')
    } finally {
      renameSpy.mockRestore()
      openSpy.mockRestore()
    }
    expect(tempExistedAtFailure).toBe(true)
    expect(tempRoot).not.toBe('')
    expect(fs.existsSync(tempRoot)).toBe(false)
    expect(fs.existsSync(destination)).toBe(false)
    expect(fs.readdirSync(beta).filter((name) => name.startsWith('.pit-copy-'))).toEqual([])
    expect(fs.readdirSync(source).sort()).toEqual(['first.txt', 'second.txt'])
    expect(fs.readFileSync(path.join(source, 'second.txt'), 'utf-8')).toBe('second payload')
  })

  it('removes the temporary folder when the source is removed mid-copy across drives', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-gone')
    const destination = path.join(beta, 'folder-gone')
    const secondSource = path.join(source, 'b.txt')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'a.txt'), 'a payload')
    fs.writeFileSync(secondSource, 'b payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const originalOpen = fs.promises.open.bind(fs.promises)
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    let tempRoot = ''
    let tempHadFirstFile = false
    const openSpy = vi.spyOn(fs.promises, 'open').mockImplementation(async (file: any, flags: any, mode?: any) => {
      const targetPath = path.resolve(String(file))
      if (flags === 'w' && targetPath.startsWith(path.join(path.resolve(beta), '.pit-copy-'))) {
        const relative = path.relative(path.resolve(beta), targetPath)
        tempRoot = path.join(beta, relative.split(path.sep)[0])
      }
      if (flags === 'r' && path.resolve(targetPath) === path.resolve(secondSource)) {
        tempHadFirstFile = fs.existsSync(path.join(tempRoot, 'a.txt'))
        fs.rmSync(secondSource, { force: true })
      }
      return originalOpen(file, flags, mode)
    })
    try {
      const result = await rename(null, source, destination)
      expect(result.error).toContain('ENOENT')
    } finally {
      renameSpy.mockRestore()
      openSpy.mockRestore()
    }
    expect(tempHadFirstFile).toBe(true)
    expect(tempRoot).not.toBe('')
    expect(fs.existsSync(tempRoot)).toBe(false)
    expect(fs.existsSync(destination)).toBe(false)
    expect(fs.readdirSync(beta).filter((name) => name.startsWith('.pit-copy-'))).toEqual([])
    expect(fs.readdirSync(source)).toEqual(['a.txt'])
    expect(fs.readFileSync(path.join(source, 'a.txt'), 'utf-8')).toBe('a payload')
  })

  it('removes a partial temporary file when the cross-drive copy is denied access', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'locked.txt')
    const destination = path.join(beta, 'locked.txt')
    fs.writeFileSync(source, 'payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const originalOpen = fs.promises.open.bind(fs.promises)
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    let tempPath = ''
    const openSpy = vi.spyOn(fs.promises, 'open').mockImplementation(async (file: any, flags: any, mode?: any) => {
      const targetPath = path.resolve(String(file))
      if (flags === 'w' && path.dirname(targetPath) === path.resolve(beta) && path.basename(targetPath).startsWith('.pit-copy-')) {
        tempPath = targetPath
        fs.writeFileSync(tempPath, 'partial')
        throw Object.assign(new Error('EACCES: permission denied, open'), { code: 'EACCES' })
      }
      return originalOpen(file, flags, mode)
    })
    try {
      const result = await rename(null, source, destination)
      expect(result.error).toContain('permission denied')
    } finally {
      renameSpy.mockRestore()
      openSpy.mockRestore()
    }
    expect(tempPath).not.toBe('')
    expect(fs.existsSync(tempPath)).toBe(false)
    expect(fs.existsSync(destination)).toBe(false)
    expect(fs.readdirSync(beta)).toEqual([])
    expect(fs.existsSync(source)).toBe(true)
    expect(fs.readFileSync(source, 'utf-8')).toBe('payload')
  })

  it('keeps an existing destination file unchanged when a cross-drive copy fails', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'source.txt')
    const destination = path.join(beta, 'destination.txt')
    fs.writeFileSync(source, 'new payload')
    fs.writeFileSync(destination, 'old payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })

    const originalOpen = fs.promises.open.bind(fs.promises)
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    const openSpy = vi.spyOn(fs.promises, 'open').mockImplementation(async (file: any, flags: any, mode?: any) => {
      if (flags === 'w' && path.basename(String(file)).startsWith('.pit-copy-')) throw new Error('copy failed')
      return originalOpen(file, flags, mode)
    })
    try {
      const result = await rename(null, source, destination)
      expect(result.error).toContain('copy failed')
    } finally {
      renameSpy.mockRestore()
      openSpy.mockRestore()
    }
    expect(fs.readFileSync(source, 'utf-8')).toBe('new payload')
    expect(fs.readFileSync(destination, 'utf-8')).toBe('old payload')
    expect(fs.readdirSync(beta)).toEqual(['destination.txt'])
  })

  it('keeps the source and removes the temporary path when the final cross-drive rename fails', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'source.txt')
    const destination = path.join(beta, 'destination.txt')
    fs.writeFileSync(source, 'new payload')
    fs.writeFileSync(destination, 'old payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })

    const renameSpy = vi.spyOn(fs.promises, 'rename')
      .mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
      .mockRejectedValueOnce(new Error('final rename failed'))
    try {
      const result = await rename(null, source, destination)
      expect(result.error).toContain('final rename failed')
    } finally {
      renameSpy.mockRestore()
    }
    expect(fs.readFileSync(source, 'utf-8')).toBe('new payload')
    expect(fs.readFileSync(destination, 'utf-8')).toBe('old payload')
    expect(fs.readdirSync(beta)).toEqual(['destination.txt'])
  })

  it('rejects a folder move and removes the temporary path when the destination appears during the copy', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-a')
    const destination = path.join(beta, 'folder-b')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'top.txt'), 'top')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const originalUtimes = fs.promises.utimes.bind(fs.promises)
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    let madeDestination = false
    const utimesSpy = vi.spyOn(fs.promises, 'utimes').mockImplementation(async (file: any, atime: any, mtime: any) => {
      const targetPath = String(file)
      if (!madeDestination && path.dirname(targetPath) === beta && path.basename(targetPath).startsWith('.pit-copy-')) {
        madeDestination = true
        fs.mkdirSync(destination)
      }
      return originalUtimes(file, atime, mtime)
    })
    try {
      const result = await rename(null, source, destination)
      expect(result.error).toContain('destination already exists')
    } finally {
      renameSpy.mockRestore()
      utimesSpy.mockRestore()
    }
    expect(fs.readFileSync(path.join(source, 'top.txt'), 'utf-8')).toBe('top')
    expect(fs.readdirSync(beta)).toEqual(['folder-b'])
    expect(fs.readdirSync(destination)).toEqual([])
  })

  it('moves a symlink between roots when rename fails with EXDEV', async (ctx) => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const target = path.join(alpha, 'target.txt')
    const source = path.join(alpha, 'link.txt')
    const destination = path.join(beta, 'link.txt')
    fs.writeFileSync(target, 'target')
    try {
      fs.symlinkSync('target.txt', source)
    } catch (err: any) {
      if (err?.code === 'EPERM' || err?.code === 'EACCES') { ctx.skip(); return }
      throw err
    }
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!

    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(null, source, destination)).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(fs.lstatSync(destination).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(destination)).toBe('target.txt')
    expect(fs.existsSync(source)).toBe(false)
  })

  it('reports progress events for a cross-drive folder move', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-progress')
    const destination = path.join(beta, 'folder-progress-moved')
    const bigPayload = Buffer.alloc(700 * 1024, 7)
    fs.mkdirSync(path.join(source, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(source, 'big.bin'), bigPayload)
    fs.writeFileSync(path.join(source, 'nested', 'small.txt'), 'small')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    const events: any[] = []
    const event = { sender: { send: (channel: string, payload: any) => { if (channel === 'fs:renameProgress') events.push(payload) } } }
    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(event, source, destination, 'move-progress')).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(events.length).toBeGreaterThan(1)
    expect(events.every((item) => item.operationId === 'move-progress')).toBe(true)
    expect(events[0].phase).toBe('scanning')
    const copying = events.filter((item) => item.phase === 'copying')
    expect(copying.length).toBeGreaterThan(0)
    expect(copying[0].from).toBe(path.resolve(source))
    expect(copying[0].to).toBe(path.resolve(destination))
    expect(copying[0].totalBytes).toBe(bigPayload.length + 5)
    expect(copying[0].totalFiles).toBe(2)
    expect(events.some((item) => item.phase === 'copying' && item.bytesCopied > 0)).toBe(true)
    expect(copying[copying.length - 1].bytesCopied).toBe(bigPayload.length + 5)
    expect(copying[copying.length - 1].filesCopied).toBe(2)
    expect(events.some((item) => item.phase === 'finalizing')).toBe(true)
    expect(events.some((item) => item.phase === 'deleting-source')).toBe(true)
    expect(events[events.length - 1].phase).toBe('done')
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.existsSync(destination)).toBe(true)
  })

  it('sends no progress events for a same-drive rename', async () => {
    const { alpha, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'same-drive.txt')
    const destination = path.join(alpha, 'same-drive-renamed.txt')
    fs.writeFileSync(source, 'x')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    const events: any[] = []
    const event = { sender: { send: (channel: string, payload: any) => { if (channel === 'fs:renameProgress') events.push(payload) } } }
    await expect(rename(event, source, destination, 'move-same-drive')).resolves.toEqual({ success: true })
    expect(events).toEqual([])
    expect(fs.existsSync(destination)).toBe(true)
  })

  it('cancels a cross-drive folder move, removes the temp path and keeps the source', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-cancel')
    const destination = path.join(beta, 'folder-cancel-moved')
    const payload = Buffer.alloc(2 * 1024 * 1024, 9)
    fs.mkdirSync(path.join(source, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(source, 'large.bin'), payload)
    fs.writeFileSync(path.join(source, 'nested', 'small.txt'), 'small')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    const cancel = mocks.handlers.get('fs:cancelRename')!
    await expect(cancel(null, 'missing-operation')).resolves.toEqual({ success: false })
    const events: any[] = []
    let cancelRequest: Promise<any> | null = null
    let triggered = false
    const event = {
      sender: {
        send: (channel: string, progress: any) => {
          if (channel !== 'fs:renameProgress') return
          events.push(progress)
          if (!triggered && progress.operationId === 'move-cancel' && progress.phase === 'copying' && progress.bytesCopied > 0) {
            triggered = true
            cancelRequest = cancel(null, 'move-cancel')
          }
        },
      },
    }
    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      const result = await rename(event, source, destination, 'move-cancel')
      expect(triggered).toBe(true)
      expect(result).toMatchObject({ error: 'Move cancelled.', cancelled: true })
      await expect(cancelRequest).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(events[events.length - 1].phase).toBe('cancelled')
    expect(fs.existsSync(source)).toBe(true)
    expect(fs.readFileSync(path.join(source, 'large.bin')).equals(payload)).toBe(true)
    expect(fs.existsSync(destination)).toBe(false)
    expect(fs.readdirSync(beta)).toEqual([])
  })

  it('cancels a cross-drive folder move during scanning and keeps the source', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-cancel-scan')
    const destination = path.join(beta, 'folder-cancel-scan-moved')
    fs.mkdirSync(path.join(source, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(source, 'file.txt'), 'payload')
    fs.writeFileSync(path.join(source, 'nested', 'more.txt'), 'more')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    const cancel = mocks.handlers.get('fs:cancelRename')!
    const events: any[] = []
    let cancelRequest: Promise<any> | null = null
    const event = {
      sender: {
        send: (channel: string, progress: any) => {
          if (channel !== 'fs:renameProgress') return
          events.push(progress)
          if (!cancelRequest && progress.operationId === 'move-cancel-scan' && progress.phase === 'scanning') {
            cancelRequest = cancel(null, 'move-cancel-scan')
          }
        },
      },
    }
    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(event, source, destination, 'move-cancel-scan'))
        .resolves.toEqual({ error: 'Move cancelled.', cancelled: true })
      expect(cancelRequest).not.toBeNull()
      await expect(cancelRequest).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(events[0].phase).toBe('scanning')
    expect(events[events.length - 1].phase).toBe('cancelled')
    expect(events.some((item) => item.phase === 'copying' || item.phase === 'finalizing' || item.phase === 'deleting-source')).toBe(false)
    expect(fs.existsSync(source)).toBe(true)
    expect(fs.readdirSync(source).sort()).toEqual(['file.txt', 'nested'])
    expect(fs.readFileSync(path.join(source, 'file.txt'), 'utf-8')).toBe('payload')
    expect(fs.readFileSync(path.join(source, 'nested', 'more.txt'), 'utf-8')).toBe('more')
    expect(fs.existsSync(destination)).toBe(false)
    expect(fs.readdirSync(beta)).toEqual([])
  })

  it('cancels a cross-drive move near 99% before it reaches finalizing', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-cancel-late')
    const destination = path.join(beta, 'folder-cancel-late-moved')
    const payload = Buffer.alloc(1024 * 1024, 4)
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'large.bin'), payload)
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    const cancel = mocks.handlers.get('fs:cancelRename')!
    const events: any[] = []
    let cancelRequest: Promise<any> | null = null
    let triggeredAt = 0
    const event = {
      sender: {
        send: (channel: string, progress: any) => {
          if (channel !== 'fs:renameProgress') return
          events.push(progress)
          if (!cancelRequest && progress.operationId === 'move-cancel-late' && progress.phase === 'copying'
            && progress.totalBytes > 0 && progress.bytesCopied * 100 >= progress.totalBytes * 99) {
            triggeredAt = progress.bytesCopied
            cancelRequest = cancel(null, 'move-cancel-late')
          }
        },
      },
    }
    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(event, source, destination, 'move-cancel-late')).resolves.toEqual({ error: 'Move cancelled.', cancelled: true })
      expect(cancelRequest).not.toBeNull()
      expect(triggeredAt).toBeGreaterThanOrEqual(payload.length * 0.99)
      await expect(cancelRequest).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(events[events.length - 1].phase).toBe('cancelled')
    expect(events.some((item) => item.phase === 'finalizing' || item.phase === 'deleting-source')).toBe(false)
    expect(fs.existsSync(source)).toBe(true)
    expect(fs.readFileSync(path.join(source, 'large.bin')).equals(payload)).toBe(true)
    expect(fs.existsSync(destination)).toBe(false)
    expect(fs.readdirSync(beta)).toEqual([])
  })

  it('rejects cancel once the move is finalizing or deleting the source', async () => {
    const { alpha, beta, roots } = await workspaceWithTwoRoots()
    const source = path.join(alpha, 'folder-commit')
    const destination = path.join(beta, 'folder-commit-moved')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'payload.txt'), 'payload')
    registerFsHandlers(() => null, () => alpha, undefined, () => roots)
    const rename = mocks.handlers.get('fs:rename')!
    const cancel = mocks.handlers.get('fs:cancelRename')!
    const events: any[] = []
    const cancelRequests: Array<Promise<any>> = []
    const event = {
      sender: {
        send: (channel: string, progress: any) => {
          if (channel !== 'fs:renameProgress') return
          events.push(progress)
          if (progress.operationId === 'move-commit' && (progress.phase === 'finalizing' || progress.phase === 'deleting-source')) {
            cancelRequests.push(cancel(null, 'move-commit'))
          }
        },
      },
    }
    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
    try {
      await expect(rename(event, source, destination, 'move-commit')).resolves.toEqual({ success: true })
    } finally {
      spy.mockRestore()
    }
    expect(cancelRequests).toHaveLength(2)
    await expect(Promise.all(cancelRequests)).resolves.toEqual([{ success: false }, { success: false }])
    expect(events.some((item) => item.phase === 'finalizing')).toBe(true)
    expect(events.some((item) => item.phase === 'deleting-source')).toBe(true)
    expect(events[events.length - 1].phase).toBe('done')
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.readdirSync(destination)).toEqual(['payload.txt'])
    expect(fs.readFileSync(path.join(destination, 'payload.txt'), 'utf-8')).toBe('payload')
    expect(fs.readdirSync(beta)).toEqual(['folder-commit-moved'])
  })

  it('runs git handlers for a root-2 repository and rejects paths outside all roots', async () => {
    const { parent, alpha, beta, roots } = await workspaceWithTwoRoots()
    const git = (...args: string[]) => execFileSync('git', args, { cwd: beta, stdio: 'ignore' })
    fs.writeFileSync(path.join(beta, 'b.txt'), 'beta one\n')
    git('init', '-q')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    git('add', '.')
    git('commit', '-q', '-m', 'init b.txt')
    fs.writeFileSync(path.join(beta, 'b.txt'), 'beta two\n')

    registerGitHandlers(() => roots)
    const status = await mocks.handlers.get('git:status')!(null, beta)
    expect(status.error).toBeUndefined()
    expect(status.modified).toContain('b.txt')

    const diff = await mocks.handlers.get('git:diff')!(null, beta, path.join(beta, 'b.txt'))
    expect(diff.error).toBeUndefined()
    expect(diff).toContain('-beta one')
    expect(diff).toContain('+beta two')

    const log = await mocks.handlers.get('git:log')!(null, beta, 5)
    expect(log).toHaveLength(1)
    expect(log[0].message).toBe('init b.txt')

    const fileLog = await mocks.handlers.get('git:fileLog')!(null, beta, path.join(beta, 'b.txt'), 5)
    expect(fileLog).toHaveLength(1)
    const outsideFileLog = await mocks.handlers.get('git:fileLog')!(null, beta, path.join(alpha, 'a.txt'), 5)
    expect(outsideFileLog.error).toContain('outside the repository')

    const outside = path.join(parent, 'outside-repo')
    fs.mkdirSync(outside)
    const blockedStatus = await mocks.handlers.get('git:status')!(null, outside)
    expect(blockedStatus.error).toContain('outside the open workspace')
    const blockedDiff = await mocks.handlers.get('git:diff')!(null, beta, path.join(parent, 'outside.txt'))
    expect(blockedDiff.error).toContain('outside the workspace root')
    expect(await mocks.handlers.get('git:isRepo')!(null, outside)).toBe(false)
  })
})

describe('tree, search, and diff across two roots (#92)', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    mocks.userData = tempDir('pit-mr-userdata-')
  })

  it('fs:readDirectory accepts root 2 and rejects paths outside all roots', async () => {
    const { parent, alpha, beta } = await workspaceWithTwoRoots()
    fs.writeFileSync(path.join(beta, 'beta-file.ts'), 'export const beta = 1\n')
    const outside = path.join(parent, 'outside.txt')
    fs.writeFileSync(outside, 'no')
    registerFsHandlers(() => null, () => alpha, undefined, () => [
      { id: 'root-1', path: alpha, name: 'alpha' },
      { id: 'root-2', path: beta, name: 'beta' },
    ])
    const read = mocks.handlers.get('fs:readDirectory')!
    const entries = await read(null, beta)
    expect(Array.isArray(entries)).toBe(true)
    expect((entries as any[]).map((entry) => entry.name)).toContain('beta-file.ts')
    const blocked = await read(null, parent)
    expect((blocked as any).error).toContain('outside the open workspace')
    const readFile = mocks.handlers.get('fs:readFile')!
    const outsideRead = await readFile(null, outside)
    expect((outsideRead as any).error).toContain('outside the open workspace')
  })

  it('search spans both roots with root labels and per-root ignore rules', async () => {
    const { alpha, beta } = await workspaceWithTwoRoots()
    fs.writeFileSync(path.join(alpha, 'a.ts'), 'const needle = "alpha"\n')
    fs.writeFileSync(path.join(beta, 'b.ts'), 'const needle = "beta"\n')
    fs.writeFileSync(path.join(beta, 'ignored.ts'), 'const needle = "ignored"\n')
    fs.writeFileSync(path.join(beta, '.gitignore'), 'ignored.ts\n')
    const result = await searchWorkspaceFiles([alpha, beta], { query: 'needle' })
    const labels = [...new Set(result.matches.map((match) => match.root))].sort()
    expect(labels).toEqual(['alpha', 'beta'])
    const paths = result.matches.map((match) => match.path.replace(/\\/g, '/'))
    expect(paths.some((file) => file.endsWith('/b.ts'))).toBe(true)
    expect(paths.some((file) => file.endsWith('/ignored.ts'))).toBe(false)
  })

  it('agent write_file to root 2 is allowed and a path outside both roots is rejected', async () => {
    const { parent, alpha, beta } = await workspaceWithTwoRoots()
    const roots = [
      { id: 'root-1', path: alpha, name: 'alpha' },
      { id: 'root-2', path: beta, name: 'beta' },
    ]
    registerToolHandlers(() => alpha, () => roots)
    const execute = mocks.handlers.get('tool:execute')!
    const allowed = await execute({ sender: { send: () => {} } }, {
      name: 'write_file',
      args: { path: path.join(beta, 'written.txt'), content: 'ok' },
      workspace: alpha,
    })
    expect(allowed.error).toBeUndefined()
    expect(fs.readFileSync(path.join(beta, 'written.txt'), 'utf-8')).toBe('ok')

    const outsidePath = path.join(parent, 'blocked.txt')
    const blocked = await execute({ sender: { send: () => {} } }, {
      name: 'write_file',
      args: { path: outsidePath, content: 'no' },
      workspace: alpha,
    })
    expect(blocked.error).toContain('inside the open workspace')
    expect(fs.existsSync(outsidePath)).toBe(false)

    const relativeBlocked = await execute({ sender: { send: () => {} } }, {
      name: 'write_file',
      args: { path: 'beta/../outside-relative.txt', content: 'no' },
      workspace: alpha,
    })
    expect(relativeBlocked.error).toBeTruthy()
    expect(fs.existsSync(path.join(parent, 'outside-relative.txt'))).toBe(false)
  })

  it('agent relative path "<rootName>/rel" writes into root 2', async () => {
    const { alpha, beta } = await workspaceWithTwoRoots()
    const roots = [
      { id: 'root-1', path: alpha, name: 'alpha' },
      { id: 'root-2', path: beta, name: 'beta' },
    ]
    registerToolHandlers(() => alpha, () => roots)
    const execute = mocks.handlers.get('tool:execute')!
    const result = await execute({ sender: { send: () => {} } }, {
      name: 'write_file',
      args: { path: 'beta/relative.txt', content: 'rel' },
      workspace: alpha,
    })
    expect(result.error).toBeUndefined()
    expect(fs.readFileSync(path.join(beta, 'relative.txt'), 'utf-8')).toBe('rel')
  })

  it('git diff mentions run per root with --relative from the root', async () => {
    const repoTop = tempDir('pit-mr-repo-')
    const subRoot = path.join(repoTop, 'sub')
    fs.mkdirSync(subRoot)
    fs.writeFileSync(path.join(repoTop, 'top.txt'), 'one\n')
    fs.writeFileSync(path.join(subRoot, 'note.txt'), 'one\n')
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repoTop, stdio: 'ignore' })
    git('init', '-q')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    fs.writeFileSync(path.join(repoTop, 'top.txt'), 'two\n')
    fs.writeFileSync(path.join(subRoot, 'note.txt'), 'two\n')

    const topDiff = await gitDiffForMention(repoTop, 'working')
    expect(typeof topDiff).toBe('string')
    expect(String(topDiff)).toContain('top.txt')
    expect(String(topDiff)).toContain('sub/note.txt')

    const subDiff = await gitDiffForMention(subRoot, 'working')
    expect(String(subDiff)).toContain('a/note.txt')
    expect(String(subDiff)).not.toContain('a/sub/note.txt')
    expect(String(subDiff)).not.toContain('top.txt')

    const subFileDiff = await gitDiffForMention(subRoot, 'file', 'note.txt')
    expect(String(subFileDiff)).toContain('a/note.txt')
    expect(String(subFileDiff)).not.toContain('top.txt')
  })

  it('resolves a file mention and a diff mention in root 2 through the multi-root guard', async () => {
    const { alpha, beta, workspace } = await workspaceWithTwoRoots()
    fs.writeFileSync(path.join(alpha, 'a.txt'), 'alpha\n')
    fs.writeFileSync(path.join(beta, 'b.txt'), 'beta\n')
    const rootModels = workspace.roots
    const workspaceRoot = await resolveInWorkspace(alpha, rootModels)
    expect('root' in workspaceRoot).toBe(true)
    const primaryRootId = workspace.primaryRootId
    const calls: Array<{ root: string; scope: string; filePath?: string }> = []
    const response = await resolveContextMentions({
      workspace: alpha,
      roots: rootModels,
      primaryRootId,
      mentions: [
        { kind: 'file', path: 'beta/b.txt' },
        { kind: 'diff', scope: 'file', path: 'beta/b.txt' },
      ],
      budgetTokens: 4000,
      readGitDiff: async (scope, filePath) => {
        calls.push({ root: alpha, scope, filePath: filePath || '' })
        return 'diff --git a/b.txt b/b.txt\n+beta\n'
      },
    })
    expect(response.ok).toBe(true)
    if (!response.ok) return
    const fileMention = response.mentions.find((mention) => mention.kind === 'file')
    expect(fileMention?.content).toContain('beta\n')
    const diffMention = response.mentions.find((mention) => mention.kind === 'diff')
    expect(diffMention?.content).toContain('beta/b.txt')
    expect(calls[0]?.filePath).toContain('beta/b.txt')
  })
})
