/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Main-process allow-list for workspace roots. Renderer-supplied workspacePath
 * values are accepted only after fs:openDirectory or a persisted recent entry.
 */
import fs from 'fs'
import path from 'path'

const MAX_RECENT = 20

let activeRegistry: WorkspaceRegistry | null = null

export function normalizeWorkspaceRoot(workspace: string): string {
  return path.resolve(workspace).replace(/[\\/]+$/, '').toLocaleLowerCase()
}

/** Bind the process-wide registry used by settings + shared-state gates. */
export function setActiveWorkspaceRegistry(registry: WorkspaceRegistry | null): void {
  activeRegistry = registry
}

export function getActiveWorkspaceRegistry(): WorkspaceRegistry | null {
  return activeRegistry
}

export class WorkspaceRegistry {
  private allowed = new Set<string>()

  constructor(private readonly recentFile: string) {}

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await fs.promises.readFile(this.recentFile, 'utf8')) as { paths?: unknown }
      if (!Array.isArray(raw.paths)) return
      for (const item of raw.paths) {
        if (typeof item === 'string' && item.trim()) this.allowed.add(normalizeWorkspaceRoot(item))
      }
    } catch {
      /* first run or corrupt file — start empty */
    }
  }

  /** Remember a root from openDirectory or a seeded settings/recent entry. */
  async remember(workspace: string, persist = true): Promise<void> {
    if (typeof workspace !== 'string' || !workspace.trim()) return
    const key = normalizeWorkspaceRoot(workspace)
    this.allowed.add(key)
    if (persist) await this.persistNewest(workspace)
  }

  isTrusted(workspace: string): boolean {
    if (typeof workspace !== 'string' || !workspace.trim()) return false
    return this.allowed.has(normalizeWorkspaceRoot(workspace))
  }

  private async persistNewest(workspace: string): Promise<void> {
    const newest = path.resolve(workspace)
    let existing: string[] = []
    try {
      const raw = JSON.parse(await fs.promises.readFile(this.recentFile, 'utf8')) as { paths?: unknown }
      if (Array.isArray(raw.paths)) existing = raw.paths.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    } catch { /* empty */ }
    const next = [newest, ...existing.filter((item) => normalizeWorkspaceRoot(item) !== normalizeWorkspaceRoot(newest))].slice(0, MAX_RECENT)
    await fs.promises.mkdir(path.dirname(this.recentFile), { recursive: true })
    const tmp = `${this.recentFile}.${process.pid}.tmp`
    await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, paths: next }, null, 2), 'utf8')
    await fs.promises.rename(tmp, this.recentFile)
  }
}
