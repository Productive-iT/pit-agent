/**
 * Lazy ARIA file tree for Code mode. Loads one directory at a time via readDirectory.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { FileEntry } from '../types'

export const PAGE_SIZE = 200

export type ExplorerTreeHandle = {
  /** Drop cached children for the given dirs and reload if they are visible (root or expanded). */
  reloadDirs: (dirs: string[]) => void
  /** Drop cache/expanded/error/page state for a path and all normalizeDirKey descendants. */
  purgeSubtree: (dirPath: string) => void
}

type ExplorerTreeProps = {
  workspacePath: string | null
  /** Multi-root workspace roots (#92); each root renders as a top node with its name. */
  roots?: Array<{ id: string; path: string; name: string; available?: boolean }>
  selectedPath: string | null
  onSelect: (entry: FileEntry) => void
  onOpenFile: (file: FileEntry) => void
  onRename: () => void
  onDelete: () => void
  onOpenFolder: () => void
  onRemoveRoot?: (rootId: string) => void
}

type FlatNode =
  | { kind: 'entry'; entry: FileEntry; level: number; parentPath: string }
  | { kind: 'status'; id: string; level: number; text: string }
  | { kind: 'more'; path: string; level: number; remaining: number }

export function parentDir(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return idx <= 0 ? filePath : filePath.slice(0, idx)
}

export function isExpandableDir(entry: FileEntry): boolean {
  return entry.isDirectory === true && entry.isSymlink !== true
}

function normalizeDirKey(dirPath: string): string {
  return dirPath.replace(/[\\/]+$/, '')
}

function isSubtreeKey(key: string, rootKey: string): boolean {
  const normalized = normalizeDirKey(key)
  const root = normalizeDirKey(rootKey)
  return normalized === root || normalized.startsWith(`${root}/`) || normalized.startsWith(`${root}\\`)
}

function dropSubtreeRecord<T>(record: Record<string, T>, rootKey: string): Record<string, T> {
  const next = { ...record }
  for (const key of Object.keys(next)) {
    if (isSubtreeKey(key, rootKey)) delete next[key]
  }
  return next
}

function nodeFocusId(node: FlatNode): string {
  if (node.kind === 'entry') return node.entry.path
  if (node.kind === 'more') return `${node.path}::more`
  return node.id
}

export const ExplorerTree = forwardRef<ExplorerTreeHandle, ExplorerTreeProps>(function ExplorerTree(
  { workspacePath, roots, selectedPath, onSelect, onOpenFile, onRename, onDelete, onOpenFolder, onRemoveRoot },
  ref,
) {
  const rootList = roots && roots.length ? roots : []
  const rootsKey = rootList.map((root) => `${normalizeDirKey(root.path)}:${root.available === false ? 'missing' : 'ok'}`).join('|')
  const [rootExpanded, setRootExpanded] = useState<Set<string>>(() => new Set())
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [childrenByDir, setChildrenByDir] = useState<Record<string, FileEntry[]>>({})
  const [visibleCount, setVisibleCount] = useState<Record<string, number>>({})
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set())
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [focusedPath, setFocusedPath] = useState<string | null>(null)

  const childrenRef = useRef(childrenByDir)
  const expandedRef = useRef(expanded)
  const workspaceRef = useRef(workspacePath)
  const rootsRef = useRef(rootList)
  const epochRef = useRef(0)
  childrenRef.current = childrenByDir
  expandedRef.current = expanded
  workspaceRef.current = workspacePath
  rootsRef.current = rootList

  const loadDir = useCallback(async (dirPath: string, force = false) => {
    const key = normalizeDirKey(dirPath)
    if (!force && childrenRef.current[key]) return
    const epoch = epochRef.current
    setLoadingDirs((prev) => new Set(prev).add(key))
    setErrors((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
    try {
      const result = await window.api.readDirectory(key)
      if (epoch !== epochRef.current) return
      if (result && typeof result === 'object' && !Array.isArray(result) && 'error' in result) {
        setErrors((prev) => ({ ...prev, [key]: String((result as { error: string }).error) }))
        setChildrenByDir((prev) => {
          const next = { ...prev }
          delete next[key]
          return next
        })
        return
      }
      const entries = Array.isArray(result) ? result as FileEntry[] : []
      setChildrenByDir((prev) => ({ ...prev, [key]: entries }))
      setVisibleCount((prev) => ({ ...prev, [key]: prev[key] ?? PAGE_SIZE }))
    } catch (error) {
      if (epoch !== epochRef.current) return
      setErrors((prev) => ({ ...prev, [key]: error instanceof Error ? error.message : String(error) }))
    } finally {
      if (epoch === epochRef.current) {
        setLoadingDirs((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      }
    }
  }, [])

  useEffect(() => {
    epochRef.current += 1
    setExpanded(new Set())
    setChildrenByDir({})
    childrenRef.current = {}
    setVisibleCount({})
    setLoadingDirs(new Set())
    setErrors({})
    setFocusedPath(null)
    setRootExpanded(new Set(rootList.map((root) => root.id)))
    if (rootList.length) {
      for (const root of rootList) if (root.available !== false) void loadDir(root.path, true)
    } else if (workspacePath) void loadDir(workspacePath, true)
  }, [workspacePath, rootsKey, loadDir])

  useImperativeHandle(ref, () => ({
    reloadDirs(dirs: string[]) {
      const unique = [...new Set(dirs.map(normalizeDirKey).filter(Boolean))]
      if (unique.length === 0) return
      setChildrenByDir((prev) => {
        const next = { ...prev }
        for (const dir of unique) delete next[dir]
        childrenRef.current = next
        return next
      })
      const primaryKey = workspaceRef.current ? normalizeDirKey(workspaceRef.current) : ''
      const rootKeys = new Set(rootsRef.current.filter((item) => item.available !== false).map((item) => normalizeDirKey(item.path)))
      const missingKeys = new Set(rootsRef.current.filter((item) => item.available === false).map((item) => normalizeDirKey(item.path)))
      for (const dir of unique) {
        if (missingKeys.has(dir)) continue
        if (dir === primaryKey || rootKeys.has(dir) || expandedRef.current.has(dir)) void loadDir(dir, true)
      }
    },
    purgeSubtree(dirPath: string) {
      const rootKey = normalizeDirKey(dirPath)
      if (!rootKey) return
      setChildrenByDir((prev) => {
        const next = dropSubtreeRecord(prev, rootKey)
        childrenRef.current = next
        return next
      })
      setVisibleCount((prev) => dropSubtreeRecord(prev, rootKey))
      setErrors((prev) => dropSubtreeRecord(prev, rootKey))
      setExpanded((prev) => {
        const next = new Set<string>()
        for (const key of prev) {
          if (!isSubtreeKey(key, rootKey)) next.add(key)
        }
        expandedRef.current = next
        return next
      })
      setLoadingDirs((prev) => {
        const next = new Set<string>()
        for (const key of prev) {
          if (!isSubtreeKey(key, rootKey)) next.add(key)
        }
        return next
      })
    },
  }), [loadDir])

  const toggleDir = useCallback((entry: FileEntry) => {
    if (!isExpandableDir(entry)) return
    const key = normalizeDirKey(entry.path)
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else {
        next.add(key)
        void loadDir(key)
      }
      return next
    })
  }, [loadDir])

  const expandDir = useCallback((entry: FileEntry) => {
    if (!isExpandableDir(entry)) return
    const key = normalizeDirKey(entry.path)
    setExpanded((prev) => {
      if (prev.has(key)) return prev
      const next = new Set(prev)
      next.add(key)
      void loadDir(key)
      return next
    })
  }, [loadDir])

  const collapseDir = useCallback((entry: FileEntry) => {
    const key = normalizeDirKey(entry.path)
    setExpanded((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }, [])

  const flatNodes = useMemo(() => {
    const nodes: FlatNode[] = []
    if (!workspacePath) return nodes

    const visit = (dirPath: string, level: number, skipSelf = false) => {
      const key = normalizeDirKey(dirPath)
      if (loadingDirs.has(key) && !childrenByDir[key]) {
        nodes.push({ kind: 'status', id: `${key}::loading`, level, text: 'Loading…' })
        return
      }
      if (errors[key] && !childrenByDir[key]) {
        nodes.push({ kind: 'status', id: `${key}::error`, level, text: errors[key] })
        return
      }
      const children = childrenByDir[key] || []
      const limit = visibleCount[key] ?? PAGE_SIZE
      const shown = children.slice(0, limit)
      for (const entry of shown) {
        nodes.push({ kind: 'entry', entry, level, parentPath: key })
        if (isExpandableDir(entry) && expanded.has(normalizeDirKey(entry.path))) visit(entry.path, level + 1)
      }
      if (children.length > limit) nodes.push({ kind: 'more', path: key, level, remaining: children.length - limit })
    }

    if (rootList.length) {
      for (const root of rootList) {
        if (root.available !== false && rootExpanded.has(root.id)) visit(root.path, 2, true)
      }
    } else visit(workspacePath, 1)
    return nodes
  }, [workspacePath, rootsKey, rootExpanded, childrenByDir, expanded, loadingDirs, errors, visibleCount])

  const focusableIds = useMemo(() => flatNodes.map(nodeFocusId), [flatNodes])

  useEffect(() => {
    if (focusableIds.length === 0) {
      setFocusedPath(null)
      return
    }
    if (!focusedPath || !focusableIds.includes(focusedPath)) setFocusedPath(focusableIds[0])
  }, [focusableIds, focusedPath])

  const moveFocus = (delta: number) => {
    if (focusableIds.length === 0) return
    const index = Math.max(0, focusableIds.indexOf(focusedPath || focusableIds[0]))
    setFocusedPath(focusableIds[Math.min(focusableIds.length - 1, Math.max(0, index + delta))])
  }

  const showMore = (dirPath: string) => {
    const key = normalizeDirKey(dirPath)
    setVisibleCount((prev) => ({ ...prev, [key]: (prev[key] ?? PAGE_SIZE) + PAGE_SIZE }))
  }

  const activateFocused = () => {
    const node = flatNodes.find((item) => nodeFocusId(item) === focusedPath)
    if (!node) return
    if (node.kind === 'more') {
      showMore(node.path)
      return
    }
    if (node.kind !== 'entry') return
    onSelect(node.entry)
    if (node.entry.isDirectory) toggleDir(node.entry)
    else onOpenFile(node.entry)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const node = flatNodes.find((item) => item.kind === 'entry' && item.entry.path === focusedPath)
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        moveFocus(1)
        break
      case 'ArrowUp':
        event.preventDefault()
        moveFocus(-1)
        break
      case 'Home':
        event.preventDefault()
        if (focusableIds[0]) setFocusedPath(focusableIds[0])
        break
      case 'End':
        event.preventDefault()
        if (focusableIds.length) setFocusedPath(focusableIds[focusableIds.length - 1])
        break
      case 'Enter':
        event.preventDefault()
        activateFocused()
        break
      case 'ArrowRight':
        event.preventDefault()
        if (node?.kind === 'entry' && isExpandableDir(node.entry)) {
          const key = normalizeDirKey(node.entry.path)
          if (!expanded.has(key)) expandDir(node.entry)
          else {
            const child = flatNodes.find((item) => item.kind === 'entry' && item.parentPath === key)
            if (child && child.kind === 'entry') setFocusedPath(child.entry.path)
          }
        }
        break
      case 'ArrowLeft':
        event.preventDefault()
        if (node?.kind === 'entry') {
          const key = normalizeDirKey(node.entry.path)
          if (isExpandableDir(node.entry) && expanded.has(key)) collapseDir(node.entry)
          else if (workspacePath && normalizeDirKey(node.parentPath) !== normalizeDirKey(workspacePath)) {
            setFocusedPath(node.parentPath)
          }
        }
        break
      default:
        break
    }
  }

  const renderLevel = (dirPath: string, level: number): ReactNode => {
    const key = normalizeDirKey(dirPath)
    const children = childrenByDir[key]
    if (!children) {
      if (loadingDirs.has(key)) {
        return <div role="treeitem" aria-level={level} className="vd-code-tree-status" style={{ paddingLeft: (level - 1) * 12 }}>Loading…</div>
      }
      if (errors[key]) {
        return <div role="treeitem" aria-level={level} className="vd-code-tree-status" style={{ paddingLeft: (level - 1) * 12 }}>{errors[key]}</div>
      }
      return null
    }
    const limit = visibleCount[key] ?? PAGE_SIZE
    const shown = children.slice(0, limit)
    return <>
      {shown.map((entry) => {
        const expandable = isExpandableDir(entry)
        const entryKey = normalizeDirKey(entry.path)
        const isExpanded = expandable && expanded.has(entryKey)
        const selected = selectedPath === entry.path
        return <div
          key={entry.path}
          role="treeitem"
          aria-label={entry.isSymlink ? `${entry.name} (symlink)` : entry.name}
          aria-level={level}
          aria-expanded={expandable ? isExpanded : undefined}
          aria-selected={selected}
          tabIndex={focusedPath === entry.path ? 0 : -1}
          className={`vd-code-treeitem${selected ? ' active' : ''}${entry.isSymlink ? ' symlink' : ''}`}
          style={{ paddingLeft: (level - 1) * 12 }}
          title={entry.path}
          onClick={(event) => {
            event.stopPropagation()
            setFocusedPath(entry.path)
            onSelect(entry)
            if (entry.isDirectory) toggleDir(entry)
            else onOpenFile(entry)
          }}
          onFocus={(event) => {
            event.stopPropagation()
            setFocusedPath(entry.path)
          }}
        >
          <span className="vd-code-tree-twistie" aria-hidden="true">{expandable ? (isExpanded ? '▾' : '▸') : entry.isDirectory ? '▸' : '·'}</span>
          <span>{entry.name}{entry.isSymlink ? ' ↗' : ''}</span>
          {isExpanded ? <div role="group">{renderLevel(entry.path, level + 1)}</div> : null}
        </div>
      })}
      {children.length > limit ? <button
        type="button"
        role="treeitem"
        aria-level={level}
        tabIndex={focusedPath === `${key}::more` ? 0 : -1}
        className="vd-code-tree-more"
        style={{ paddingLeft: (level - 1) * 12 }}
        onClick={(event) => {
          event.stopPropagation()
          setFocusedPath(`${key}::more`)
          showMore(key)
        }}
        onFocus={(event) => {
          event.stopPropagation()
          setFocusedPath(`${key}::more`)
        }}
      >Show more ({children.length - limit} more)</button> : null}
    </>
  }

  if (!workspacePath && rootList.length === 0) {
    return <div className="vd-code-explorer-tree" role="tree" aria-label="Code explorer files">
      <div className="vd-code-empty">Open a folder to browse files.<button type="button" className="btn btn-sm" onClick={onOpenFolder}>Open Folder</button></div>
    </div>
  }

  return <div className="vd-code-explorer-tree" role="tree" aria-label="Code explorer files" tabIndex={-1} onKeyDown={onKeyDown}>
    {rootList.length > 0 ? rootList.map((root) => {
      const isOpen = rootExpanded.has(root.id)
      const unavailable = root.available === false
      return <div key={root.id} className="vd-code-tree-root">
        <div
          role="treeitem"
          aria-level={1}
          aria-label={root.name}
          aria-expanded={isOpen}
          aria-selected={false}
          tabIndex={-1}
          className={`vd-code-treeitem vd-code-tree-root-node${unavailable ? ' unavailable' : ''}`}
          title={unavailable ? `${root.path} (folder not found)` : root.path}
          onClick={(event) => {
            event.stopPropagation()
            setRootExpanded((prev) => {
              const next = new Set(prev)
              if (next.has(root.id)) next.delete(root.id)
              else next.add(root.id)
              return next
            })
          }}
        >
          <span className="vd-code-tree-twistie" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
          <span>{root.name}</span>
          {unavailable ? <span className="vd-code-tree-root-badge">Unavailable</span> : null}
          {rootList.length > 1 && onRemoveRoot ? <button
            type="button"
            className="vd-code-tree-root-remove"
            aria-label={`Remove ${root.name} from workspace`}
            title="Remove from workspace"
            onClick={(event) => { event.stopPropagation(); onRemoveRoot(root.id) }}
          >×</button> : null}
        </div>
        {isOpen ? (unavailable
          ? <div role="group"><div role="treeitem" aria-level={2} className="vd-code-tree-status" style={{ paddingLeft: 12 }}>Folder not found. Restore it and click Refresh, or remove it.</div></div>
          : <div role="group">{renderLevel(root.path, 2)}</div>) : null}
      </div>
    }) : renderLevel(workspacePath!, 1)}
    {selectedPath ? <div className="vd-code-file-actions"><button type="button" onClick={onRename}>Rename</button><button type="button" onClick={onDelete}>Delete</button></div> : null}
  </div>
})

export default ExplorerTree
