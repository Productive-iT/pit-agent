/**
 * Workspace search + replace with preview, selection, apply, and disk undo.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import { setEditorModelContent } from '../lib/editorModels'
import { attachDialogFocus } from '../lib/dialogFocus'
import {
  groupMatchesByFile,
  parseGlobList,
  WORKSPACE_SEARCH_DEFAULT_LIMIT,
  type FileFingerprint,
  type SkippedFile,
  type WorkspaceSearchMatch,
} from '../lib/workspaceSearchReplace'
import { applyWorkspaceReplace, undoDiskReplacements, type DiskUndoEntry, type ReplaceFileResult } from '../lib/workspaceReplaceApply'

type ConfirmState = {
  mode: 'selected' | 'file' | 'all'
  matches: WorkspaceSearchMatch[]
  filePath?: string
}

function shortPath(workspacePath: string | null, filePath: string, rootLabel?: string): string {
  let shown = filePath
  if (workspacePath) {
    const root = workspacePath.replace(/[\\/]+$/, '')
    if (filePath.toLowerCase().startsWith(root.toLowerCase())) shown = `~${filePath.slice(root.length)}` || '~'
  }
  return rootLabel ? `[${rootLabel}] ${shown}` : shown
}

export default function WorkspaceSearchPanel() {
  const {
    workspacePath, setSelectedFile, addOpenFile,
    applyTabEdit, ensureOpenTab,
  } = useStore()
  const [query, setQuery] = useState('')
  const [replace, setReplace] = useState('')
  const [regex, setRegex] = useState(false)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [includeGlobs, setIncludeGlobs] = useState('')
  const [excludeGlobs, setExcludeGlobs] = useState('')
  const [matches, setMatches] = useState<WorkspaceSearchMatch[]>([])
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [truncated, setTruncated] = useState(false)
  const [skipped, setSkipped] = useState<SkippedFile[]>([])
  const [fingerprints, setFingerprints] = useState<Record<string, FileFingerprint>>({})
  const [status, setStatus] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchId, setSearchId] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [summary, setSummary] = useState<ReplaceFileResult[] | null>(null)
  const [undoables, setUndoables] = useState<DiskUndoEntry[]>([])
  const confirmRef = useRef<HTMLDivElement>(null)
  const searchIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!confirm) return
    return attachDialogFocus(confirmRef.current, () => setConfirm(null))
  }, [confirm])

  const grouped = useMemo(() => groupMatchesByFile(matches), [matches])

  const runSearch = useCallback(async () => {
    if (!workspacePath || !query.trim()) return
    const id = `ws-${Date.now()}`
    searchIdRef.current = id
    setSearchId(id)
    setSearching(true)
    setStatus('Searching…')
    setSummary(null)
    try {
      const result = await window.api.workspaceSearch({
        searchId: id,
        query: query.trim(),
        replace,
        regex,
        caseSensitive,
        wholeWord,
        includeGlobs: parseGlobList(includeGlobs),
        excludeGlobs: parseGlobList(excludeGlobs),
        limit: WORKSPACE_SEARCH_DEFAULT_LIMIT,
      })
      if (searchIdRef.current !== id) return
      if (result && typeof result === 'object' && 'cancelled' in result && result.cancelled) {
        setStatus('Search cancelled.')
        return
      }
      if (result && typeof result === 'object' && 'error' in result && result.error) {
        setStatus(String(result.error))
        setMatches([])
        setSelected(new Set())
        return
      }
      const nextMatches = Array.isArray((result as { matches?: WorkspaceSearchMatch[] }).matches)
        ? (result as { matches: WorkspaceSearchMatch[] }).matches
        : []
      setMatches(nextMatches)
      setSelected(new Set(nextMatches.map((match) => match.id)))
      setTruncated(Boolean((result as { truncated?: boolean }).truncated))
      setSkipped(Array.isArray((result as { skipped?: SkippedFile[] }).skipped) ? (result as { skipped: SkippedFile[] }).skipped : [])
      setFingerprints((result as { fingerprints?: Record<string, FileFingerprint> }).fingerprints || {})
      const skippedNote = Array.isArray((result as { skipped?: SkippedFile[] }).skipped) && (result as { skipped: SkippedFile[] }).skipped.length
        ? ` · ${(result as { skipped: SkippedFile[] }).skipped.length} skipped`
        : ''
      const more = (result as { truncated?: boolean }).truncated ? ` · more matches (cap ${WORKSPACE_SEARCH_DEFAULT_LIMIT})` : ''
      setStatus(`${nextMatches.length} match(es)${more}${skippedNote}`)
    } finally {
      if (searchIdRef.current === id) {
        setSearching(false)
        setSearchId(null)
        searchIdRef.current = null
      }
    }
  }, [workspacePath, query, replace, regex, caseSensitive, wholeWord, includeGlobs, excludeGlobs])

  const cancelSearch = useCallback(async () => {
    const id = searchIdRef.current || searchId
    if (!id) return
    await window.api.workspaceSearchCancel(id)
    setStatus('Cancelling…')
  }, [searchId])

  const toggleMatch = (id: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleFile = (filePath: string, fileMatches: WorkspaceSearchMatch[]) => {
    setSelected((current) => {
      const next = new Set(current)
      const allOn = fileMatches.every((match) => next.has(match.id))
      for (const match of fileMatches) {
        if (allOn) next.delete(match.id)
        else next.add(match.id)
      }
      return next
    })
  }

  const openMatch = (match: WorkspaceSearchMatch) => {
    setSelectedFile(match.path)
    addOpenFile(match.path)
  }

  const requestReplace = (mode: ConfirmState['mode'], filePath?: string) => {
    let target: WorkspaceSearchMatch[] = []
    if (mode === 'selected') target = matches.filter((match) => selected.has(match.id))
    else if (mode === 'file' && filePath) target = matches.filter((match) => match.path === filePath)
    else target = matches
    if (target.length === 0) {
      setStatus('No matches selected.')
      return
    }
    setConfirm({ mode, matches: target, filePath })
  }

  const applyConfirmed = async () => {
    if (!confirm) return
    const target = confirm.matches
    setConfirm(null)
    const state = useStore.getState()
    const openPaths = new Set([...state.openFiles, ...Object.keys(state.openTabs)])
    const summaryResult = await applyWorkspaceReplace(
      target,
      { query, replace, regex, caseSensitive, wholeWord },
      {
        openPaths,
        getOpenContent: (filePath) => useStore.getState().openTabs[filePath]?.content,
        applyToOpenTab: (filePath, content) => {
          const existing = useStore.getState().openTabs[filePath]?.content
          ensureOpenTab(filePath, existing ?? content)
          applyTabEdit(filePath, content)
          setEditorModelContent(filePath, content)
          addOpenFile(filePath)
        },
        readFile: async (filePath) => {
          const result = await window.api.readFile(filePath)
          if ('error' in result) return result
          return { content: result.content }
        },
        writeFile: (filePath, content) => window.api.writeFile(filePath, content),
        fingerprints,
      },
    )
    setSummary(summaryResult.results)
    setUndoables(summaryResult.undoables)
    const replaced = summaryResult.results.filter((item) => item.status === 'replaced').length
    const skippedCount = summaryResult.results.filter((item) => item.status === 'skipped').length
    const failed = summaryResult.results.filter((item) => item.status === 'failed').length
    setStatus(`Replace done: ${replaced} replaced, ${skippedCount} skipped, ${failed} failed.`)
    const replacedPaths = new Set(summaryResult.results.filter((item) => item.status === 'replaced').map((item) => item.path))
    setMatches((current) => current.filter((match) => !replacedPaths.has(match.path)))
    setSelected((current) => {
      const next = new Set<string>()
      for (const id of current) {
        if (!target.some((match) => match.id === id && replacedPaths.has(match.path))) next.add(id)
      }
      return next
    })
  }

  const undoLast = async () => {
    if (undoables.length === 0) return
    const results = await undoDiskReplacements(
      undoables,
      (filePath, content) => window.api.writeFile(filePath, content),
      async (filePath) => {
        const result = await window.api.readFile(filePath)
        if ('error' in result) return result
        return { content: result.content }
      },
    )
    setUndoables([])
    setSummary(results)
    const restored = results.filter((item) => item.status === 'replaced').length
    const skippedCount = results.filter((item) => item.status === 'skipped').length
    setStatus(`Undo replace: restored ${restored}, skipped ${skippedCount}.`)
  }

  const confirmFiles = confirm ? new Set(confirm.matches.map((match) => match.path)).size : 0

  return (
    <div className="vd-workspace-search" aria-label="Workspace search and replace">
      {confirm && (
        <div className="vd-scheduled-approval-overlay" role="presentation">
          <div ref={confirmRef} className="vd-scheduled-approval-card" role="dialog" aria-modal="true" aria-label="Confirm replace">
            <h2>Confirm replace</h2>
            <p>
              Replace {confirm.matches.length} match(es) in {confirmFiles} file(s)
              {confirm.mode === 'file' && confirm.filePath ? ` (${shortPath(workspacePath, confirm.filePath)})` : ''}?
            </p>
            <div className="pit-settings-control">
              <button type="button" onClick={() => setConfirm(null)}>Cancel</button>
              <button type="button" className="btn-success" onClick={() => { void applyConfirmed() }}>Replace</button>
            </div>
          </div>
        </div>
      )}

      <div className="vd-code-search-row">
        <input
          aria-label="Search in files"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') void runSearch() }}
          placeholder="Search"
        />
        <button type="button" onClick={() => { void runSearch() }} aria-label="Run search" disabled={!workspacePath || searching}>⌕</button>
        {searching && <button type="button" onClick={() => { void cancelSearch() }} aria-label="Cancel search">Cancel</button>}
      </div>
      <div className="vd-code-search-row">
        <input
          aria-label="Replace in files"
          value={replace}
          onChange={(event) => setReplace(event.target.value)}
          placeholder="Replace ($1 supported)"
        />
      </div>
      <div className="vd-workspace-search-toggles" role="group" aria-label="Search options">
        <label><input type="checkbox" checked={regex} onChange={(event) => setRegex(event.target.checked)} /> Regex</label>
        <label><input type="checkbox" checked={caseSensitive} onChange={(event) => setCaseSensitive(event.target.checked)} /> Case</label>
        <label><input type="checkbox" checked={wholeWord} onChange={(event) => setWholeWord(event.target.checked)} /> Word</label>
      </div>
      <div className="vd-code-search-row">
        <input aria-label="Include globs" value={includeGlobs} onChange={(event) => setIncludeGlobs(event.target.value)} placeholder="Include globs (e.g. **/*.ts)" />
      </div>
      <div className="vd-code-search-row">
        <input aria-label="Exclude globs" value={excludeGlobs} onChange={(event) => setExcludeGlobs(event.target.value)} placeholder="Exclude globs" />
      </div>
      <div className="vd-workspace-search-actions">
        <button type="button" disabled={selected.size === 0} onClick={() => requestReplace('selected')}>Replace selected</button>
        <button type="button" disabled={matches.length === 0} onClick={() => requestReplace('all')}>Replace all</button>
        <button type="button" disabled={undoables.length === 0} onClick={() => { void undoLast() }}>Undo replace</button>
      </div>
      {status && <div className="vd-workspace-search-status" role="status">{status}</div>}
      {truncated && <div className="vd-workspace-search-status">Result cap reached — refine the query for more.</div>}
      {skipped.length > 0 && (
        <details className="vd-workspace-search-skipped">
          <summary>{skipped.length} skipped file(s)</summary>
          <ul>
            {skipped.slice(0, 40).map((item) => (
              <li key={`${item.path}:${item.reason}`}>{shortPath(workspacePath, item.path)} — {item.reason}</li>
            ))}
          </ul>
        </details>
      )}
      {summary && (
        <div className="vd-workspace-search-summary" aria-label="Replace summary">
          {summary.map((item) => (
            <div key={item.path}>{shortPath(workspacePath, item.path)}: {item.status}{item.reason ? ` (${item.reason})` : ''}{item.wroteDisk ? ' [disk]' : item.status === 'replaced' ? ' [buffer]' : ''}</div>
          ))}
        </div>
      )}
      <div className="vd-workspace-search-results">
        {matches.length === 0 ? (
          <div className="vd-code-empty">No workspace matches yet.</div>
        ) : (
          [...grouped.entries()].map(([filePath, fileMatches]) => {
            const allOn = fileMatches.every((match) => selected.has(match.id))
            const rootLabel = fileMatches[0]?.root
            return (
              <div key={filePath} className="vd-workspace-search-file">
                <div className="vd-workspace-search-file-header">
                  <label>
                    <input type="checkbox" checked={allOn} onChange={() => toggleFile(filePath, fileMatches)} aria-label={`Select all in ${shortPath(workspacePath, filePath, rootLabel)}`} />
                    <button type="button" className="vd-workspace-search-file-name" onClick={() => { setSelectedFile(filePath); addOpenFile(filePath) }}>{shortPath(workspacePath, filePath, rootLabel)}</button>
                  </label>
                  <button type="button" onClick={() => requestReplace('file', filePath)}>Replace all in file</button>
                </div>
                {fileMatches.map((match) => (
                  <div key={match.id} className="vd-workspace-search-match">
                    <label>
                      <input type="checkbox" checked={selected.has(match.id)} onChange={() => toggleMatch(match.id)} aria-label={`Match ${match.path}:${match.line}`} />
                      <button type="button" className="vd-workspace-search-match-loc" onClick={() => openMatch(match)}>{match.line}:{match.column}</button>
                    </label>
                    <pre className="vd-workspace-search-preview" aria-label="Before and after preview">{`- ${match.lineBefore}\n+ ${match.lineAfter}`}</pre>
                  </div>
                ))}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
