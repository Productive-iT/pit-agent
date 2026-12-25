/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Chat folders and folders metadata for conversation history (#90).
 * Pure Node (no Electron imports) so it can be unit tested against a temp directory.
 *
 * The folder metadata lives in `<conversations>/store.json`:
 *   { "schemaVersion": 2, "folders": [{ "id", "name", "createdAt", "pinned" }] }
 * A store without `schemaVersion` is an old (v1) store. It loads as version 2
 * with no folders and nothing pinned. Before the first migrated write the
 * original file is copied to `store.json.v1.bak` once, and an existing
 * `.v1.bak` is never overwritten. An unknown or corrupt store file is never
 * overwritten or wiped: it loads read-only with an error message.
 */
import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import {
  STORE_FILE_BASE,
  deleteConversation,
  isValidFolderId,
  isValidSessionId,
  listConversations,
  readConversation,
  saveConversation,
  type StoredConversation,
} from './conversationStore'

export const FOLDER_SCHEMA_VERSION = 2
export const FOLDER_NAME_MAX_CHARS = 80
export const STORE_FILE_NAME = `${STORE_FILE_BASE}.json`
export const STORE_V1_BACKUP_NAME = `${STORE_FILE_NAME}.v1.bak`
export const MAX_FOLDERS = 200
export const FOLDER_DELETE_MODES = ['keep-chats', 'delete-chats'] as const
export type FolderDeleteMode = (typeof FOLDER_DELETE_MODES)[number]

export type ChatFolder = {
  id: string
  name: string
  createdAt: number
  pinned: boolean
}

export type FolderStoreState = {
  schemaVersion: number
  folders: ChatFolder[]
  /** True when the store file is corrupt or from an unknown version. Never written while set. */
  readOnly: boolean
  error?: string
  /** True when an old store without schemaVersion was loaded in memory. */
  migratedFromV1: boolean
}

export type FolderListResult = FolderStoreState | { error: string }
export type FolderMutationResult = { folder: ChatFolder } | { error: string }
export type FolderDeleteResult = {
  success: true
  folderId: string
  mode: FolderDeleteMode
  conversationIds: string[]
} | { error: string }

const storeFile = (dir: string) => path.join(dir, STORE_FILE_NAME)
const v1BackupFile = (dir: string) => path.join(dir, STORE_V1_BACKUP_NAME)

function corrupt(error: string): FolderStoreState {
  return { schemaVersion: FOLDER_SCHEMA_VERSION, folders: [], readOnly: true, error, migratedFromV1: false }
}

/** Trim and bound a folder name. Returns null when it is not 1 to 80 characters. */
export function normalizeFolderName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim()
  if (name.length < 1 || name.length > FOLDER_NAME_MAX_CHARS) return null
  return name
}

const nameKey = (name: string) => name.toLocaleLowerCase()

function normalizeStoredFolders(value: unknown): ChatFolder[] | null {
  if (!Array.isArray(value) || value.length > MAX_FOLDERS) return null
  const folders: ChatFolder[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const item = raw as Record<string, unknown>
    const id = item.id
    const name = normalizeFolderName(item.name)
    if (!isValidFolderId(id) || !name) return null
    if (ids.has(id) || names.has(nameKey(name))) return null
    const createdAt = typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) && item.createdAt > 0 ? item.createdAt : Date.now()
    ids.add(id)
    names.add(nameKey(name))
    folders.push({ id, name, createdAt, pinned: item.pinned === true })
  }
  return folders
}

/** Read the folder store. Never writes. Missing file is a fresh v2 store (old installs have no store file). */
export async function readFolderStore(dir: string): Promise<FolderStoreState> {
  let text: string
  try {
    text = await fs.promises.readFile(storeFile(dir), 'utf-8')
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      return { schemaVersion: FOLDER_SCHEMA_VERSION, folders: [], readOnly: false, migratedFromV1: false }
    }
    return corrupt(`The folder store could not be read (${err?.code || 'read error'}).`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return corrupt('The folder store file is not valid JSON.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return corrupt('The folder store file is not a valid store object.')
  }
  const data = parsed as Record<string, unknown>
  if (!Object.prototype.hasOwnProperty.call(data, 'schemaVersion')) {
    // Old (v1) store: loads as version 2 with no folders and nothing pinned.
    return { schemaVersion: FOLDER_SCHEMA_VERSION, folders: [], readOnly: false, migratedFromV1: true }
  }
  if (data.schemaVersion !== FOLDER_SCHEMA_VERSION) {
    return corrupt(`The folder store version (${String(data.schemaVersion)}) is not supported by this version of the app.`)
  }
  const folders = normalizeStoredFolders(data.folders)
  if (!folders) return corrupt('The folder store file has an invalid folders list.')
  return { schemaVersion: FOLDER_SCHEMA_VERSION, folders, readOnly: false, migratedFromV1: false }
}

/** Copy the original v1 store file to `<name>.v1.bak` once. Never overwrites an existing backup. */
async function backupV1StoreOnce(dir: string): Promise<void> {
  const source = storeFile(dir)
  const backup = v1BackupFile(dir)
  if (!fs.existsSync(source) || fs.existsSync(backup)) return
  try {
    await fs.promises.copyFile(source, backup, fs.constants.COPYFILE_EXCL)
  } catch (err: any) {
    if (err?.code !== 'EEXIST') throw err
  }
}

async function writeFolderStore(dir: string, folders: ChatFolder[], migratedFromV1: boolean): Promise<void> {
  await fs.promises.mkdir(dir, { recursive: true })
  const target = storeFile(dir)
  if (migratedFromV1) await backupV1StoreOnce(dir)
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await fs.promises.writeFile(tmp, JSON.stringify({ schemaVersion: FOLDER_SCHEMA_VERSION, folders }, null, 2), 'utf-8')
    await fs.promises.rename(tmp, target)
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

async function loadWritable(dir: string): Promise<{ state: FolderStoreState } | { error: string }> {
  const state = await readFolderStore(dir)
  if (state.readOnly) {
    return { error: `${state.error || 'The folder store is unreadable.'} Folder changes are disabled to protect your data.` }
  }
  return { state }
}

function findDuplicate(folders: ChatFolder[], name: string, exceptId?: string): boolean {
  const key = nameKey(name)
  return folders.some((folder) => folder.id !== exceptId && nameKey(folder.name) === key)
}

/** List folders for the renderer. A read-only store returns its error and empty folder list. */
export async function listFolders(dir: string): Promise<FolderStoreState | { error: string }> {
  const state = await readFolderStore(dir)
  if (state.error) return { error: state.error }
  return state
}

export async function createFolder(
  dir: string,
  rawName: unknown,
  options: { pinned?: boolean; now?: number; id?: string } = {},
): Promise<FolderMutationResult> {
  const loaded = await loadWritable(dir)
  if ('error' in loaded) return loaded
  const name = normalizeFolderName(rawName)
  if (!name) return { error: `Folder name must be 1 to ${FOLDER_NAME_MAX_CHARS} characters.` }
  if (findDuplicate(loaded.state.folders, name)) return { error: 'A folder with this name already exists.' }
  if (loaded.state.folders.length >= MAX_FOLDERS) return { error: `The folder limit (${MAX_FOLDERS}) is reached.` }
  const id = options.id && isValidFolderId(options.id) ? options.id : `folder-${Date.now()}-${randomUUID().slice(0, 8)}`
  if (loaded.state.folders.some((folder) => folder.id === id)) return { error: 'Folder id already exists.' }
  const folder: ChatFolder = {
    id,
    name,
    createdAt: typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now(),
    pinned: options.pinned === true,
  }
  const folders = [...loaded.state.folders, folder]
  await writeFolderStore(dir, folders, loaded.state.migratedFromV1)
  return { folder }
}

export async function renameFolder(dir: string, id: unknown, rawName: unknown): Promise<FolderMutationResult> {
  if (!isValidFolderId(id)) return { error: 'Invalid folder id.' }
  const loaded = await loadWritable(dir)
  if ('error' in loaded) return loaded
  const existing = loaded.state.folders.find((folder) => folder.id === id)
  if (!existing) return { error: 'Folder not found.' }
  const name = normalizeFolderName(rawName)
  if (!name) return { error: `Folder name must be 1 to ${FOLDER_NAME_MAX_CHARS} characters.` }
  if (findDuplicate(loaded.state.folders, name, id)) return { error: 'A folder with this name already exists.' }
  const folder: ChatFolder = { ...existing, name }
  const folders = loaded.state.folders.map((item) => (item.id === id ? folder : item))
  await writeFolderStore(dir, folders, loaded.state.migratedFromV1)
  return { folder }
}

export async function pinFolder(dir: string, id: unknown, pinned: unknown): Promise<FolderMutationResult> {
  if (!isValidFolderId(id)) return { error: 'Invalid folder id.' }
  if (typeof pinned !== 'boolean') return { error: 'Pinned must be true or false.' }
  const loaded = await loadWritable(dir)
  if ('error' in loaded) return loaded
  const existing = loaded.state.folders.find((folder) => folder.id === id)
  if (!existing) return { error: 'Folder not found.' }
  const folder: ChatFolder = { ...existing, pinned }
  const folders = loaded.state.folders.map((item) => (item.id === id ? folder : item))
  await writeFolderStore(dir, folders, loaded.state.migratedFromV1)
  return { folder }
}

/**
 * Delete a folder.
 * - `keep-chats` (default): chats move to "No folder".
 * - `delete-chats`: the folder and every chat inside it are deleted from disk.
 */
export async function deleteFolder(
  dir: string,
  id: unknown,
  mode: unknown = 'keep-chats',
  secrets: string[] = [],
): Promise<FolderDeleteResult> {
  if (!isValidFolderId(id)) return { error: 'Invalid folder id.' }
  const deleteMode: FolderDeleteMode = mode === 'delete-chats' ? 'delete-chats' : mode === 'keep-chats' || mode === undefined || mode === null ? 'keep-chats' : (null as never)
  if (!deleteMode) return { error: 'Unknown folder delete mode.' }
  const loaded = await loadWritable(dir)
  if ('error' in loaded) return loaded
  if (!loaded.state.folders.some((folder) => folder.id === id)) return { error: 'Folder not found.' }

  const all = await listConversations(dir, Number.MAX_SAFE_INTEGER)
  const affected = all.filter((conversation) => conversation.folderId === id)
  for (const conversation of affected) {
    if (deleteMode === 'delete-chats') await deleteConversation(dir, conversation.id)
    else await saveConversation(dir, { ...conversation, folderId: null }, secrets)
  }
  const folders = loaded.state.folders.filter((folder) => folder.id !== id)
  await writeFolderStore(dir, folders, loaded.state.migratedFromV1)
  return { success: true, folderId: id, mode: deleteMode, conversationIds: affected.map((conversation) => conversation.id) }
}

/** Move a conversation into a folder, or to "No folder" when folderId is null. */
export async function moveConversation(
  dir: string,
  conversationId: unknown,
  folderId: unknown,
  secrets: string[] = [],
): Promise<{ success: true; conversation: StoredConversation } | { error: string }> {
  if (!isValidSessionId(conversationId)) return { error: 'Invalid session id.' }
  if (folderId !== null && folderId !== undefined && !isValidFolderId(folderId)) return { error: 'Invalid folder id.' }
  const target: string | null = isValidFolderId(folderId) ? folderId : null
  if (target) {
    const state = await readFolderStore(dir)
    if (state.readOnly) return { error: `${state.error || 'The folder store is unreadable.'} Folder changes are disabled to protect your data.` }
    if (!state.folders.some((folder) => folder.id === target)) return { error: 'Folder not found.' }
  }
  const existing = await readConversation(dir, conversationId)
  if (!existing) return { error: 'Conversation not found.' }
  const conversation = await saveConversation(dir, { ...existing, folderId: target }, secrets)
  return { success: true, conversation }
}

/** Pin or unpin a conversation. Pinned chats get a stable `pinnedAt` order. */
export async function pinConversation(
  dir: string,
  conversationId: unknown,
  pinned: unknown,
  options: { now?: number; secrets?: string[] } = {},
): Promise<{ success: true; conversation: StoredConversation } | { error: string }> {
  if (!isValidSessionId(conversationId)) return { error: 'Invalid session id.' }
  if (typeof pinned !== 'boolean') return { error: 'Pinned must be true or false.' }
  const existing = await readConversation(dir, conversationId)
  if (!existing) return { error: 'Conversation not found.' }
  const now = typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now()
  const pinnedAt = pinned ? (existing.pinned && existing.pinnedAt ? existing.pinnedAt : now) : undefined
  const conversation = await saveConversation(dir, { ...existing, pinned, pinnedAt }, options.secrets || [])
  return { success: true, conversation }
}
