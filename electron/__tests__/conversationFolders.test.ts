// @vitest-environment node
/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  deleteConversation,
  isValidSessionId,
  readConversation,
  listConversations,
  saveConversation,
} from '../conversationStore'
import {
  FOLDER_NAME_MAX_CHARS,
  STORE_V1_BACKUP_NAME,
  createFolder,
  deleteFolder,
  listFolders,
  moveConversation,
  pinConversation,
  pinFolder,
  readFolderStore,
  renameFolder,
} from '../conversationFolders'

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-folders-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const msg = (id: string, role: 'user' | 'assistant', content: string, timestamp = 1_700_000_000_000) =>
  ({ id, role, content, timestamp })

const storeFile = () => path.join(dir, 'store.json')
const v1Bak = () => path.join(dir, STORE_V1_BACKUP_NAME)

function writeOldConversation(id: string, content: string, extra: Record<string, unknown> = {}) {
  // Old conversation file: version 2 with no folderId and no pinnedAt.
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({
    version: 2,
    id,
    title: content,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    messages: [{ id: `${id}-m1`, role: 'user', content, timestamp: 1_700_000_000_000 }],
    ...extra,
  }))
}

describe('chat folder store migration (#90)', () => {
  it('loads an old store with no schemaVersion as version 2 with no folders and nothing pinned', async () => {
    // Old store: a JSON file with no schemaVersion (and stray legacy pins).
    fs.writeFileSync(storeFile(), JSON.stringify({ folders: [{ id: 'legacy', name: 'Legacy' }], pins: ['session-old'] }))
    writeOldConversation('session-old', 'Old chat that must stay readable')
    const originalStoreBytes = fs.readFileSync(storeFile(), 'utf-8')

    const state = await readFolderStore(dir)
    expect(state).toMatchObject({ schemaVersion: 2, folders: [], readOnly: false, migratedFromV1: true })
    expect(state.error).toBeUndefined()

    // Reading never writes: the original store and conversation are untouched.
    expect(fs.readFileSync(storeFile(), 'utf-8')).toBe(originalStoreBytes)
    expect(fs.existsSync(v1Bak())).toBe(false)

    const listed = await listConversations(dir)
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: 'session-old', pinned: false, folderId: null })
    expect(listed[0].pinnedAt).toBeUndefined()
    expect(listed[0].messages[0].content).toBe('Old chat that must stay readable')
  })

  it('copies the original v1 store to <name>.v1.bak once before the first migrated write', async () => {
    const original = JSON.stringify({ folders: [{ id: 'legacy', name: 'Legacy' }], pins: ['x'] })
    fs.writeFileSync(storeFile(), original)
    writeOldConversation('session-keep', 'History intact')

    const created = await createFolder(dir, 'Work')
    expect('folder' in created).toBe(true)
    expect(fs.existsSync(v1Bak())).toBe(true)
    expect(fs.readFileSync(v1Bak(), 'utf-8')).toBe(original)
    const migrated = JSON.parse(fs.readFileSync(storeFile(), 'utf-8'))
    expect(migrated.schemaVersion).toBe(2)
    expect(migrated.folders).toHaveLength(1)
    expect(migrated.folders[0]).toMatchObject({ name: 'Work', pinned: false })

    // A later write must not replace the v1 backup and must not add another one.
    const id = migrated.folders[0].id
    const renamed = await renameFolder(dir, id, 'Work renamed')
    expect('folder' in renamed).toBe(true)
    expect(fs.readFileSync(v1Bak(), 'utf-8')).toBe(original)
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.v1.bak'))).toEqual(['store.json.v1.bak'])

    // History is intact after migration.
    const conv = await readConversation(dir, 'session-keep')
    expect(conv?.messages[0].content).toBe('History intact')
  })

  it('never overwrites an existing .v1.bak file', async () => {
    fs.writeFileSync(storeFile(), JSON.stringify({ notes: 'old store' }))
    fs.writeFileSync(v1Bak(), 'PRE-EXISTING-BACKUP')
    const created = await createFolder(dir, 'Work')
    expect('folder' in created).toBe(true)
    expect(fs.readFileSync(v1Bak(), 'utf-8')).toBe('PRE-EXISTING-BACKUP')
  })

  it('starts a fresh version 2 store when no store file exists yet', async () => {
    writeOldConversation('session-a', 'First chat')
    const state = await readFolderStore(dir)
    expect(state).toMatchObject({ schemaVersion: 2, folders: [], readOnly: false, migratedFromV1: false })
    const created = await createFolder(dir, 'Ideas')
    expect('folder' in created).toBe(true)
    expect(fs.existsSync(v1Bak())).toBe(false)
    const saved = JSON.parse(fs.readFileSync(storeFile(), 'utf-8'))
    expect(saved).toMatchObject({ schemaVersion: 2, folders: [{ name: 'Ideas', pinned: false }] })
    // The metadata store is never listed as a conversation.
    expect((await listConversations(dir)).map((conv) => conv.id)).toEqual(['session-a'])
  })

  it('reads an existing version 2 store without migration', async () => {
    fs.writeFileSync(storeFile(), JSON.stringify({
      schemaVersion: 2,
      folders: [{ id: 'folder-a', name: 'Alpha', createdAt: 100, pinned: true }],
    }))
    const state = await readFolderStore(dir)
    expect(state).toMatchObject({ schemaVersion: 2, readOnly: false, migratedFromV1: false })
    expect(state.folders).toEqual([{ id: 'folder-a', name: 'Alpha', createdAt: 100, pinned: true }])
  })
})

describe('chat folder store corruption safety', () => {
  it('never overwrites or wipes a corrupt store file and loads it read-only', async () => {
    fs.writeFileSync(storeFile(), '{ not valid json')
    writeOldConversation('session-safe', 'Chat survives corrupt store')

    const state = await readFolderStore(dir)
    expect(state.readOnly).toBe(true)
    expect(state.error).toMatch(/not valid JSON/i)
    expect(await listFolders(dir)).toMatchObject({ error: expect.stringMatching(/not valid JSON/i) })

    const created = await createFolder(dir, 'Work')
    expect(created).toMatchObject({ error: expect.stringMatching(/disabled to protect your data/i) })
    expect(fs.readFileSync(storeFile(), 'utf-8')).toBe('{ not valid json')
    expect(fs.existsSync(v1Bak())).toBe(false)
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])

    const listed = await listConversations(dir)
    expect(listed.map((conv) => conv.id)).toEqual(['session-safe'])
  })

  it('never overwrites a store from an unknown schema version', async () => {
    const unknown = JSON.stringify({ schemaVersion: 99, folders: [] })
    fs.writeFileSync(storeFile(), unknown)
    const state = await readFolderStore(dir)
    expect(state.readOnly).toBe(true)
    expect(state.error).toMatch(/version \(99\) is not supported/i)
    const created = await createFolder(dir, 'Work')
    expect(created).toMatchObject({ error: expect.stringMatching(/disabled to protect your data/i) })
    expect(fs.readFileSync(storeFile(), 'utf-8')).toBe(unknown)
  })

  it('treats a malformed folders list as corrupt instead of wiping it', async () => {
    const bad = JSON.stringify({ schemaVersion: 2, folders: [{ id: 'bad id with spaces', name: 'X' }] })
    fs.writeFileSync(storeFile(), bad)
    const state = await readFolderStore(dir)
    expect(state.readOnly).toBe(true)
    expect(state.error).toMatch(/invalid folders list/i)
    expect(fs.readFileSync(storeFile(), 'utf-8')).toBe(bad)
  })
})

describe('chat folder operations', () => {
  it('creates, validates, and renames folders with case-insensitive duplicate checks', async () => {
    const work = await createFolder(dir, '  Work  ')
    expect('folder' in work && work.folder.name).toBe('Work')
    const workId = 'folder' in work ? work.folder.id : ''

    expect(await createFolder(dir, 'work')).toMatchObject({ error: 'A folder with this name already exists.' })
    expect(await createFolder(dir, '   ')).toMatchObject({ error: expect.stringMatching(/1 to 80 characters/) })
    expect(await createFolder(dir, 'x'.repeat(FOLDER_NAME_MAX_CHARS + 1))).toMatchObject({ error: expect.stringMatching(/1 to 80 characters/) })

    const ideas = await createFolder(dir, 'Ideas')
    expect('folder' in ideas).toBe(true)
    const ideasId = 'folder' in ideas ? ideas.folder.id : ''
    expect(await renameFolder(dir, ideasId, 'WORK')).toMatchObject({ error: 'A folder with this name already exists.' })
    expect(await renameFolder(dir, workId, 'Work')).toMatchObject({ folder: expect.objectContaining({ name: 'Work' }) })
    expect(await renameFolder(dir, ideasId, '  Later  ')).toMatchObject({ folder: expect.objectContaining({ name: 'Later' }) })
    expect(await renameFolder(dir, ideasId, '')).toMatchObject({ error: expect.stringMatching(/1 to 80 characters/) })
    expect(await renameFolder(dir, 'missing-folder', 'X')).toMatchObject({ error: 'Folder not found.' })
    expect(await renameFolder(dir, '../bad', 'X')).toMatchObject({ error: 'Invalid folder id.' })

    const state = await readFolderStore(dir)
    expect(state.folders.map((folder) => folder.name)).toEqual(['Work', 'Later'])
  })

  it('pins folders and stores the pinned flag on disk', async () => {
    const created = await createFolder(dir, 'Pinned later')
    const id = 'folder' in created ? created.folder.id : ''
    expect(await pinFolder(dir, id, true)).toMatchObject({ folder: expect.objectContaining({ pinned: true }) })
    expect((await readFolderStore(dir)).folders[0].pinned).toBe(true)
    expect(await pinFolder(dir, id, false)).toMatchObject({ folder: expect.objectContaining({ pinned: false }) })
    expect(await pinFolder(dir, id, 'yes')).toMatchObject({ error: 'Pinned must be true or false.' })
    expect(await pinFolder(dir, 'missing-folder', true)).toMatchObject({ error: 'Folder not found.' })
  })

  it('moves conversations between folders and preserves their history and pin state', async () => {
    await saveConversation(dir, { id: 'session-move', messages: [msg('m1', 'user', 'Move me')], pinned: true, pinnedAt: 1234 })
    const created = await createFolder(dir, 'Work')
    const folderId = 'folder' in created ? created.folder.id : ''

    const moved = await moveConversation(dir, 'session-move', folderId)
    expect('success' in moved && moved.success).toBe(true)
    let conv = await readConversation(dir, 'session-move')
    expect(conv).toMatchObject({ folderId, pinned: true, pinnedAt: 1234 })
    expect(conv?.messages[0].content).toBe('Move me')

    expect(await moveConversation(dir, 'session-move', 'missing-folder')).toMatchObject({ error: 'Folder not found.' })
    expect(await moveConversation(dir, 'session-move', '../escape')).toMatchObject({ error: 'Invalid folder id.' })
    expect(await moveConversation(dir, 'session-missing', folderId)).toMatchObject({ error: 'Conversation not found.' })

    const unassigned = await moveConversation(dir, 'session-move', null)
    expect('success' in unassigned && unassigned.success).toBe(true)
    conv = await readConversation(dir, 'session-move')
    expect(conv?.folderId).toBeNull()
    expect(conv).toMatchObject({ pinned: true, pinnedAt: 1234 })
  })

  it('deletes a folder and keeps its chats in "No folder" by default', async () => {
    await saveConversation(dir, { id: 'session-one', messages: [msg('m1', 'user', 'One')] })
    await saveConversation(dir, { id: 'session-two', messages: [msg('m1', 'user', 'Two')] })
    const created = await createFolder(dir, 'Work')
    const folderId = 'folder' in created ? created.folder.id : ''
    const other = await createFolder(dir, 'Other')
    const otherId = 'folder' in other ? other.folder.id : ''
    await moveConversation(dir, 'session-one', folderId)
    await moveConversation(dir, 'session-two', folderId)
    await saveConversation(dir, { id: 'session-other', messages: [msg('m1', 'user', 'Other')] })
    await moveConversation(dir, 'session-other', otherId)

    const result = await deleteFolder(dir, folderId)
    expect(result).toMatchObject({ success: true, folderId, mode: 'keep-chats' })
    expect('conversationIds' in result && [...result.conversationIds].sort()).toEqual(['session-one', 'session-two'])

    const state = await readFolderStore(dir)
    expect(state.folders.map((folder) => folder.id)).toEqual([otherId])
    expect((await readConversation(dir, 'session-one'))?.folderId).toBeNull()
    expect((await readConversation(dir, 'session-two'))?.folderId).toBeNull()
    expect((await readConversation(dir, 'session-other'))?.folderId).toBe(otherId)
    expect((await listConversations(dir)).map((conv) => conv.id).sort()).toEqual(['session-one', 'session-other', 'session-two'])
  })

  it('deletes a folder and its chats when delete-chats is requested', async () => {
    await saveConversation(dir, { id: 'session-inside', messages: [msg('m1', 'user', 'Inside')] })
    await saveConversation(dir, { id: 'session-outside', messages: [msg('m1', 'user', 'Outside')] })
    const created = await createFolder(dir, 'Doomed')
    const folderId = 'folder' in created ? created.folder.id : ''
    await moveConversation(dir, 'session-inside', folderId)

    const result = await deleteFolder(dir, folderId, 'delete-chats')
    expect(result).toMatchObject({ success: true, folderId, mode: 'delete-chats' })
    expect('conversationIds' in result && result.conversationIds).toEqual(['session-inside'])
    expect(fs.existsSync(path.join(dir, 'session-inside.json'))).toBe(false)
    expect(await readConversation(dir, 'session-inside')).toBeNull()
    expect(fs.existsSync(path.join(dir, 'session-outside.json'))).toBe(true)
    expect((await readFolderStore(dir)).folders).toEqual([])
  })

  it('rejects an unknown delete mode and a missing folder', async () => {
    expect(await deleteFolder(dir, 'missing-folder')).toMatchObject({ error: 'Folder not found.' })
    const created = await createFolder(dir, 'Work')
    const folderId = 'folder' in created ? created.folder.id : ''
    expect(await deleteFolder(dir, folderId, 'nuke-everything')).toMatchObject({ error: 'Unknown folder delete mode.' })
    expect((await readFolderStore(dir)).folders).toHaveLength(1)
  })

  it('keeps pins in place and tracks pinnedAt order for pinned chats', async () => {
    await saveConversation(dir, { id: 'session-pin', messages: [msg('m1', 'user', 'Pin me')] })
    expect(await pinConversation(dir, 'session-pin', true, { now: 1000 })).toMatchObject({ success: true })
    let conv = await readConversation(dir, 'session-pin')
    expect(conv).toMatchObject({ pinned: true, pinnedAt: 1000 })

    // Pinning an already pinned chat keeps the original pin time.
    await pinConversation(dir, 'session-pin', true, { now: 5000 })
    conv = await readConversation(dir, 'session-pin')
    expect(conv?.pinnedAt).toBe(1000)

    await pinConversation(dir, 'session-pin', false, { now: 6000 })
    conv = await readConversation(dir, 'session-pin')
    expect(conv?.pinned).toBe(false)
    expect(conv?.pinnedAt).toBeUndefined()

    expect(await pinConversation(dir, 'session-pin', 'true')).toMatchObject({ error: 'Pinned must be true or false.' })
    expect(await pinConversation(dir, 'session-missing', true)).toMatchObject({ error: 'Conversation not found.' })
  })

  it('rejects the reserved store id so the folder store file cannot be read, overwritten, or deleted', async () => {
    await saveConversation(dir, { id: 'session-a', messages: [msg('m1', 'user', 'Keep me')] })
    const created = await createFolder(dir, 'Work')
    expect('folder' in created).toBe(true)
    const before = fs.readFileSync(storeFile(), 'utf-8')
    const filesBefore = fs.readdirSync(dir).sort()

    for (const id of ['store', 'Store', 'STORE', 'store.json', 'store.json.v1.bak']) {
      expect(isValidSessionId(id)).toBe(false)
    }
    for (const id of ['store', 'STORE']) {
      await expect(saveConversation(dir, { id, messages: [msg('m1', 'user', 'Overwrite')] })).rejects.toThrow('Invalid session id')
      await expect(readConversation(dir, id)).rejects.toThrow('Invalid session id')
      await expect(deleteConversation(dir, id)).rejects.toThrow('Invalid session id')
      expect(await moveConversation(dir, id, null)).toMatchObject({ error: 'Invalid session id.' })
      expect(await pinConversation(dir, id, true)).toMatchObject({ error: 'Invalid session id.' })
    }

    expect(fs.readFileSync(storeFile(), 'utf-8')).toBe(before)
    expect(fs.readdirSync(dir).sort()).toEqual(filesBefore)
    expect((await readFolderStore(dir)).folders.map((folder) => folder.name)).toEqual(['Work'])
    expect((await listConversations(dir)).map((conv) => conv.id)).toEqual(['session-a'])
  })

  it('lifts an old pinned chat into the new shape with pinnedAt and keeps folderId null', async () => {
    writeOldConversation('session-legacy-pin', 'Old pinned chat', { pinned: true })
    const [listed] = await listConversations(dir)
    expect(listed).toMatchObject({ pinned: true, folderId: null })
    expect(typeof listed.pinnedAt).toBe('number')
    expect(listed.pinnedAt).toBeGreaterThan(0)
  })
})
