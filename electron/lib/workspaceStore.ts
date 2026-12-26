/**
 * Main-process workspace store (#92): workspace.json with a schema version, atomic
 * writes, and a corrupt file that is never overwritten. A legacy single-path
 * workspace (settings.workspacePath) loads as a one-root workspace.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Workspace, WorkspaceRootInfo } from './multiRoot'
import {
  addRoot,
  createWorkspaceFromPath,
  parseWorkspaceRecordDetailed,
  pathKey,
  primaryRoot,
  removeRoot,
  serializeWorkspace,
} from './multiRoot'

/** Mark each root as available only when its folder exists as a directory on disk. */
async function markAvailability(workspace: Workspace): Promise<Workspace> {
  const roots = await Promise.all(workspace.roots.map(async (root) => {
    const stat = await fs.promises.stat(path.resolve(root.path)).catch(() => null)
    return { ...root, available: !!stat?.isDirectory() }
  }))
  return { ...workspace, roots }
}

export class WorkspaceStore {
  private workspace: Workspace | null = null
  private corrupt = false
  private corruptMessage = ''

  constructor(private readonly file: string) {}

  get(): Workspace | null {
    return this.workspace
  }

  isCorrupt(): boolean {
    return this.corrupt
  }

  corruptReason(): string {
    return this.corruptMessage
  }

  rootModels(): WorkspaceRootInfo[] {
    return this.workspace ? [...this.workspace.roots] : []
  }

  roots(): string[] {
    return this.workspace ? this.workspace.roots.map((root) => root.path) : []
  }

  primary(): WorkspaceRootInfo | null {
    return primaryRoot(this.workspace)
  }

  primaryPath(): string {
    return this.primary()?.path || ''
  }

  private markCorrupt(reason: string): void {
    this.corrupt = true
    this.corruptMessage = reason
  }

  /** Load the persisted record; fall back to the legacy single workspacePath without touching a corrupt file. */
  async load(legacyPath?: string | null): Promise<Workspace | null> {
    this.corrupt = false
    this.corruptMessage = ''
    const legacy = typeof legacyPath === 'string' && legacyPath.trim() ? createWorkspaceFromPath(legacyPath) : null
    const fallback = legacy ? await markAvailability(legacy) : null
    let raw: string
    try {
      raw = await fs.promises.readFile(this.file, 'utf-8')
    } catch (err: any) {
      if (err?.code !== 'ENOENT') this.markCorrupt(`workspace.json could not be read (${err?.code || 'read error'}).`)
      this.workspace = fallback
      return this.workspace
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      this.markCorrupt('workspace.json is not valid JSON.')
      this.workspace = fallback
      return this.workspace
    }
    const loaded = parseWorkspaceRecordDetailed(parsed)
    if (!loaded.ok) {
      this.markCorrupt(loaded.error)
      this.workspace = fallback
      return this.workspace
    }
    this.workspace = await markAvailability(loaded.workspace)
    return this.workspace
  }

  /**
   * Explicit user recovery: copy the corrupt file to a backup, clear the corrupt flag,
   * and write the fallback workspace (or remove the bad file when there is no fallback).
   */
  async recoverCorrupt(): Promise<{ ok: true; workspace: Workspace | null; backupPath: string } | { ok: false; error: string }> {
    if (!this.corrupt) return { ok: false, error: 'workspace.json is not corrupt.' }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    let backupPath = `${this.file}.corrupt-${stamp}.bak`
    for (let counter = 1; fs.existsSync(backupPath); counter++) {
      backupPath = `${this.file}.corrupt-${stamp}-${counter}.bak`
    }
    try {
      await fs.promises.copyFile(this.file, backupPath)
    } catch (err: any) {
      if (err?.code !== 'ENOENT') {
        return { ok: false, error: `Could not back up the corrupt workspace.json: ${err?.message || String(err)}` }
      }
      backupPath = ''
    }
    const reason = this.corruptMessage
    this.corrupt = false
    this.corruptMessage = ''
    if (this.workspace) {
      const saved = await this.persist()
      if (!saved.ok) {
        this.corrupt = true
        this.corruptMessage = reason
        return { ok: false, error: saved.error }
      }
    } else {
      try {
        await fs.promises.rm(this.file, { force: true })
      } catch (err: any) {
        this.corrupt = true
        this.corruptMessage = reason
        return { ok: false, error: `workspace.json could not be removed (${err?.code || 'error'}).` }
      }
    }
    return { ok: true, workspace: this.workspace, backupPath }
  }

  private async persist(): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!this.workspace) return { ok: false, error: 'No workspace is open.' }
    if (this.corrupt) {
      const detail = this.corruptMessage ? ` ${this.corruptMessage}` : ''
      return { ok: false, error: `workspace.json is corrupt; the original file was kept and not overwritten.${detail}` }
    }
    try {
      await fs.promises.mkdir(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`
      await fs.promises.writeFile(tmp, serializeWorkspace(this.workspace), 'utf-8')
      await fs.promises.rename(tmp, this.file)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Open a folder as a fresh one-root workspace (legacy "Open folder" behavior). */
  async openSingle(input: string): Promise<{ ok: true; workspace: Workspace } | { ok: false; error: string }> {
    if (!String(input || '').trim()) return { ok: false, error: 'A folder path is required.' }
    const next = createWorkspaceFromPath(input)
    const current = this.workspace
    if (current && current.roots.length === 1 && pathKey(current.roots[0].path) === pathKey(next.roots[0].path)) {
      return { ok: true, workspace: current }
    }
    this.workspace = next
    const saved = await this.persist()
    if (!saved.ok && !this.corrupt) {
      this.workspace = current
      return { ok: false, error: saved.error }
    }
    return { ok: true, workspace: next }
  }

  /** Keep the in-memory workspace aligned with a trusted shared-state workspace switch. */
  async syncPrimaryFromShared(sharedPath: string): Promise<boolean> {
    if (typeof sharedPath !== 'string' || !sharedPath.trim()) return false
    const current = this.primaryPath()
    if (current && pathKey(current) === pathKey(sharedPath)) return false
    if (!current && this.workspace) return false
    const result = await this.openSingle(sharedPath)
    return result.ok
  }

  async addRoot(input: string): Promise<{ ok: true; workspace: Workspace; root: WorkspaceRootInfo } | { ok: false; error: string }> {
    const base = this.workspace || createWorkspaceFromPath(input)
    const previous = this.workspace
    const result = await addRoot(base, input)
    if (!result.ok) return result
    this.workspace = result.workspace
    const saved = await this.persist()
    if (!saved.ok) {
      this.workspace = previous
      return { ok: false, error: saved.error }
    }
    return { ok: true, workspace: result.workspace, root: result.root }
  }

  async removeRoot(rootId: string): Promise<{ ok: true; workspace: Workspace } | { ok: false; error: string }> {
    if (!this.workspace) return { ok: false, error: 'No workspace is open.' }
    const previous = this.workspace
    const result = removeRoot(this.workspace, rootId)
    if (!result.ok) return result
    this.workspace = result.workspace
    const saved = await this.persist()
    if (!saved.ok) {
      this.workspace = previous
      return { ok: false, error: saved.error }
    }
    return { ok: true, workspace: result.workspace }
  }
}
