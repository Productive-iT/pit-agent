/**
 * @author Virender Dhiman
 * @year 2025
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * CodeEditor — Monaco-powered code editor
 *
 * Features:
 * - Full VS Code editor (Monaco) with syntax highlighting
 * - Tab management for multiple open files
 * - Ctrl+S to save, Ctrl+W to close tabs
 * - File dirty indicator (unsaved changes dot)
 * - Language auto-detection from file extension
 * - Minimap, bracket matching, code folding
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { lazy, Suspense } from 'react'
import type * as Monaco from 'monaco-editor'
import { useStore } from '../store'
import { rootBadgeForPath } from '../lib/workspaceRoots'
import {
  findWorkspaceReferences,
  isValidIdentifier,
  pickLikelyDefinition,
  renameWorkspaceIdentifier,
  type WorkspaceReference,
} from '../lib/editorIntelligence'
import { buildInlineEditHunks, rejectInlineEditHunk, summarizeInlineEdit, type InlineEditHunk } from '../lib/inlineEdits'
import {
  activeSelectionEditProvider,
  canRequestSelectionEdit,
  cleanSelectionEditText,
  resolveSelectionTarget,
  selectionEditContext,
  type SelectionRange,
} from '../lib/selectionEdit'
import { completionWords, filterCompletionWords } from '../lib/editorCompletions'
import { resolveThemeMode } from '../lib/theme'
import { attachDialogFocus } from '../lib/dialogFocus'
import { isTabDirty } from '../lib/editorTabs'
import {
  disposeEditorModel,
  ensureEditorModel,
  getEditorModel,
  isModelChangeSuppressed,
  retargetEditorModel,
  setEditorModelContent,
  setMonacoApi,
} from '../lib/editorModels'
import { ensureInlineCompletionsProvider } from '../lib/monacoInlineCompletions'

export type EditorDeletePromptHandler = (filePath: string) => Promise<'keep' | 'close'>

let deletePromptHandler: EditorDeletePromptHandler | null = null

/** CodeEditor registers the attachDialogFocus delete prompt; tests may stub this. */
export function registerDeletePromptHandler(handler: EditorDeletePromptHandler | null): void {
  deletePromptHandler = handler
}

/** Used by explorer delete of an open file. */
function tabIsDirty(filePath: string): boolean {
  const tab = useStore.getState().openTabs[filePath]
  const alt = getEditorModel(filePath)?.getAlternativeVersionId()
  return isTabDirty(tab, alt)
}

/** One model per path: dispose it only when no pane shows that path anymore. */
function disposeModelIfUnused(filePath: string): void {
  const state = useStore.getState()
  const shownInPane = state.paneFiles.primary === filePath || state.paneFiles.secondary === filePath
  if (!shownInPane) disposeEditorModel(filePath)
}

export async function promptDeleteOpenFile(filePath: string): Promise<'keep' | 'close'> {
  if (!tabIsDirty(filePath)) {
    useStore.getState().closeOpenFile(filePath)
    disposeModelIfUnused(filePath)
    return 'close'
  }
  if (deletePromptHandler) return deletePromptHandler(filePath)
  const choice = window.confirm(`"${filePath.split(/[/\\]/).pop()}" has unsaved changes.\n\nOK = Close without saving\nCancel = Keep as unsaved`)
  if (choice) {
    useStore.getState().closeOpenFile(filePath)
    disposeModelIfUnused(filePath)
    return 'close'
  }
  return 'keep'
}

let monacoEditorImport: Promise<typeof import('../lib/monacoEditor')> | null = null
const loadMonacoEditor = () => (monacoEditorImport ??= import('../lib/monacoEditor'))
const Editor = lazy(loadMonacoEditor)

function getLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || ''
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
    json: 'json', md: 'markdown', css: 'css', scss: 'scss',
    html: 'html', py: 'python', rs: 'rust', go: 'go',
    yaml: 'yaml', yml: 'yaml', toml: 'toml', sh: 'shell', bash: 'shell',
    sql: 'sql', xml: 'xml', java: 'java', c: 'c', cpp: 'cpp',
    h: 'c', hpp: 'cpp', cs: 'csharp', rb: 'ruby', php: 'php',
    swift: 'swift', kt: 'kotlin', r: 'r', dart: 'dart',
    vue: 'html', svelte: 'html', graphql: 'graphql',
  }
  return map[ext] || 'plaintext'
}

function hasLspSupport(language: string): boolean {
  return ['typescript', 'javascript', 'python', 'go', 'rust', 'c', 'cpp', 'csharp'].includes(language)
}

function getIcon(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || ''
  const map: Record<string, string> = {
    ts: '🟦', tsx: '🟦', js: '🟨', jsx: '🟨', json: '📦',
    md: '📝', css: '🎨', html: '🌐', py: '🐍', rs: '🦀',
    go: '🔵', yaml: '⚙️', yml: '⚙️', sh: '⬛',
  }
  return map[ext] || '📄'
}

type ClosePrompt = {
  paths: string[]
  mode: 'tabs' | 'delete'
  resolveDelete?: (choice: 'keep' | 'close') => void
}

type SelectionEditStreamPayload = {
  requestId: string
  type: 'chunk' | 'done' | 'cancelled' | 'error'
  text?: string
  error?: string
  model?: string
}

type SelectionEditSession = {
  stage: 'prompt' | 'streaming' | 'preview'
  instruction: string
  mode: 'selection' | 'line'
  range: SelectionRange
  before: string
  contextBefore: string
  contextAfter: string
  path: string
  language: string
  versionId: number
  originalContent: string
  requestId: string | null
  raw: string
  proposed: string
  hunks: InlineEditHunk[]
  error: string
  stale: boolean
  top: number
  left: number
}

type CodeEditorProps = { pane?: 'primary' | 'secondary' }

export default function CodeEditor({ pane = 'primary' }: CodeEditorProps) {
  const {
    selectedFile: focusedFile, setSelectedFile, fileContent, setFileContent,
    fileDirty, openFiles, openTabs, addOpenFile, closeOpenFile,
    ensureOpenTab, applyTabEdit, markTabSaved, setTabSavedAltVersion, getDirtyFiles,
    allFiles, addTerminalEntry, workspacePath, workspaceRoots, fileEditHistory, removeFileEdit, settings,
    paneFiles, activePane, focusPane, setPaneFile,
  } = useStore()
  // Each pane shows its own file from the shared tab list; selectedFile mirrors the focused pane.
  const selectedFile = pane === 'primary' ? paneFiles.primary : paneFiles.secondary
  const isActivePane = activePane === pane
  const isPrimaryPane = pane === 'primary'

  const [monacoTheme, setMonacoTheme] = useState<'vs' | 'vs-dark'>(() => (
    resolveThemeMode(settings.theme, window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') === 'dark' ? 'vs-dark' : 'vs'
  ))
  const [languageReady, setLanguageReady] = useState(false)
  const [references, setReferences] = useState<WorkspaceReference[]>([])
  const [diagnostics, setDiagnostics] = useState<Array<WorkspaceReference & { message: string; severity: 'error' | 'warning' | 'info' }>>([])
  const [referenceWord, setReferenceWord] = useState('')
  const [pendingReveal, setPendingReveal] = useState<WorkspaceReference | null>(null)
  const [dismissedInlineHunks, setDismissedInlineHunks] = useState<Set<string>>(() => new Set())
  const [closePrompt, setClosePrompt] = useState<ClosePrompt | null>(null)
  const [saveAllStatus, setSaveAllStatus] = useState<string | null>(null)
  const [selectionEdit, setSelectionEdit] = useState<SelectionEditSession | null>(null)
  const selectionEditRequestRef = useRef<string | null>(null)
  const selectionEditPendingRef = useRef(false)
  const selectionEditTokenRef = useRef(0)
  const selectionEditBufferRef = useRef<SelectionEditStreamPayload[]>([])
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null)
  const completionProviderRef = useRef<Monaco.IDisposable | null>(null)
  const completionWordsRef = useRef<string[]>([])
  const completionEnabledRef = useRef(false)
  const closeDialogRef = useRef<HTMLDivElement>(null)
  completionEnabledRef.current = settings.autocompleteEnabled === true
  const editorContent = selectedFile ? (openTabs[selectedFile]?.content ?? (selectedFile === focusedFile ? fileContent : '')) : ''
  const dirtyCount = getDirtyFiles().length
  const selectedDirty = selectedFile ? tabIsDirty(selectedFile) : false

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    const updateTheme = () => {
      const mode = resolveThemeMode(settings.theme, media?.matches ? 'dark' : 'light')
      setMonacoTheme(mode === 'dark' ? 'vs-dark' : 'vs')
    }
    media?.addEventListener('change', updateTheme)
    updateTheme()
    return () => media?.removeEventListener('change', updateTheme)
  }, [settings.theme])

  useEffect(() => {
    editorRef.current?.updateOptions({
      quickSuggestions: { other: settings.autocompleteEnabled === true, comments: false, strings: false },
      suggestOnTriggerCharacters: settings.autocompleteEnabled === true,
      tabCompletion: settings.autocompleteEnabled === true ? 'on' : 'off',
      wordBasedSuggestions: settings.autocompleteEnabled === true ? 'matchingDocuments' : 'off',
      inlineSuggest: { enabled: settings.inlineSuggestionsEnabled === true },
    })
  }, [settings.autocompleteEnabled, settings.inlineSuggestionsEnabled])

  const language = useMemo(() => selectedFile ? getLanguage(selectedFile) : 'plaintext', [selectedFile])
  const hasTsLanguageService = language === 'typescript' || language === 'javascript'
  const hasLanguageService = hasLspSupport(language)
  const latestInlineEdit = useMemo(() => {
    if (!selectedFile) return null
    return [...fileEditHistory].reverse().find((edit) => edit.path === selectedFile) || null
  }, [fileEditHistory, selectedFile])
  const latestInlineEditSummary = useMemo(() => (
    latestInlineEdit ? summarizeInlineEdit(latestInlineEdit.before, latestInlineEdit.after) : null
  ), [latestInlineEdit])
  const inlineEditHunks = useMemo(() => (
    latestInlineEdit
      ? buildInlineEditHunks(latestInlineEdit.before, latestInlineEdit.after).filter((hunk) => !dismissedInlineHunks.has(hunk.id))
      : []
  ), [dismissedInlineHunks, latestInlineEdit])
  const localCompletionWords = useMemo(() => (
    completionWords(editorContent, allFiles.map((file) => file.path), openFiles)
  ), [allFiles, editorContent, openFiles])

  useEffect(() => {
    completionWordsRef.current = localCompletionWords
  }, [localCompletionWords])

  useEffect(() => {
    setDismissedInlineHunks(new Set())
  }, [latestInlineEdit?.timestamp])

  const attachModelForPath = useCallback((filePath: string, content: string) => {
    const model = ensureEditorModel(filePath, content, getLanguage(filePath))
    if (model) {
      const tab = useStore.getState().openTabs[filePath]
      if (tab && tab.savedAltVersionId == null && !isTabDirty(tab)) {
        setTabSavedAltVersion(filePath, model.getAlternativeVersionId())
      }
      if (editorRef.current && editorRef.current.getModel() !== model) {
        editorRef.current.setModel(model)
      }
    }
  }, [setTabSavedAltVersion])

  // Load from disk only when the tab is not already open; otherwise swap Monaco models.
  useEffect(() => {
    if (!selectedFile) return
    const existing = useStore.getState().openTabs[selectedFile]
    if (existing) {
      attachModelForPath(selectedFile, existing.content)
      addOpenFile(selectedFile)
      return
    }
    let cancelled = false
    window.api.readFile(selectedFile).then((result) => {
      if (cancelled || !('content' in result)) return
      ensureOpenTab(selectedFile, result.content)
      attachModelForPath(selectedFile, result.content)
    })
    return () => { cancelled = true }
  }, [selectedFile, addOpenFile, attachModelForPath, ensureOpenTab])

  useEffect(() => {
    let cancelled = false
    if (!selectedFile) return
    setLanguageReady(false)
    loadMonacoEditor()
      .then((module) => module.ensureMonacoLanguage(language))
      .finally(() => {
        if (!cancelled) setLanguageReady(true)
      })
    return () => { cancelled = true }
  }, [language, selectedFile])

  const savePath = useCallback(async (filePath: string): Promise<{ ok: true } | { ok: false; error: string }> => {
    const tab = useStore.getState().openTabs[filePath]
    if (!tab) return { ok: false, error: 'Tab is not open.' }
    try {
      const result = await window.api.writeFile(filePath, tab.content)
      if ('success' in result) {
        const alt = getEditorModel(filePath)?.getAlternativeVersionId() ?? null
        markTabSaved(filePath, tab.content, alt)
        return { ok: true }
      }
      return { ok: false, error: result.error || 'Save blocked.' }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }, [markTabSaved])

  const handleSave = useCallback(async () => {
    if (!selectedFile) return
    const result = await savePath(selectedFile)
    if (!result.ok) {
      addTerminalEntry({ id: Date.now().toString(), type: 'error', content: result.error || 'Save blocked.', timestamp: Date.now() })
      return
    }
    if (isPrimaryPane && workspacePath && hasLanguageService) {
      const next = await window.api.lspDiagnostics(workspacePath, selectedFile)
      if (Array.isArray(next)) setDiagnostics(next)
    }
  }, [addTerminalEntry, hasLanguageService, isPrimaryPane, savePath, selectedFile, workspacePath])

  const handleSaveAll = useCallback(async () => {
    const dirty = getDirtyFiles()
    if (dirty.length === 0) {
      setSaveAllStatus(null)
      return
    }
    const failures: string[] = []
    for (const file of dirty) {
      const result = await savePath(file.path)
      if (!result.ok) failures.push(`${file.path}: ${result.error}`)
    }
    if (failures.length) {
      setSaveAllStatus(`Save all finished with ${failures.length} failure(s).`)
      addTerminalEntry({ id: Date.now().toString(), type: 'error', content: `Save all failures:\n${failures.join('\n')}`, timestamp: Date.now() })
    } else {
      setSaveAllStatus(`Saved ${dirty.length} file(s).`)
      addTerminalEntry({ id: Date.now().toString(), type: 'success', content: `Saved ${dirty.length} file(s).`, timestamp: Date.now() })
    }
  }, [addTerminalEntry, getDirtyFiles, savePath])

  const finishCloseTabs = useCallback((paths: string[]) => {
    for (const filePath of paths) {
      closeOpenFile(filePath)
      disposeModelIfUnused(filePath)
    }
  }, [closeOpenFile])

  const requestCloseTabs = useCallback((paths: string[]) => {
    const dirtyPaths = paths.filter((filePath) => tabIsDirty(filePath))
    if (dirtyPaths.length === 0) {
      finishCloseTabs(paths)
      return
    }
    setClosePrompt({ paths, mode: 'tabs' })
  }, [finishCloseTabs])

  // Ctrl+S / Ctrl+W (active pane only)
  useEffect(() => {
    if (!isActivePane) return
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault()
        void handleSave()
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'w') {
        e.preventDefault()
        if (selectedFile) requestCloseTabs([selectedFile])
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [handleSave, isActivePane, requestCloseTabs, selectedFile])

  const handleTabClick = useCallback((filePath: string) => {
    setPaneFile(pane, filePath)
    focusPane(pane)
  }, [focusPane, pane, setPaneFile])

  const handleCloseTab = useCallback((e: React.MouseEvent, filePath: string) => {
    e.stopPropagation()
    focusPane(pane)
    requestCloseTabs([filePath])
  }, [focusPane, pane, requestCloseTabs])

  useEffect(() => {
    if (!closePrompt) return
    return attachDialogFocus(closeDialogRef.current, () => setClosePrompt(null))
  }, [closePrompt])

  const currentIdentifier = useCallback(() => {
    const editor = editorRef.current
    const model = editor?.getModel()
    const position = editor?.getPosition()
    if (!editor || !model || !position) return ''
    return model.getWordAtPosition(position)?.word || ''
  }, [])

  const currentPosition = useCallback(() => {
    const position = editorRef.current?.getPosition()
    return position ? { line: position.lineNumber, column: position.column } : null
  }, [])

  const openReference = useCallback((ref: WorkspaceReference) => {
    setPendingReveal(ref)
    focusPane(pane)
    setSelectedFile(ref.path)
    addOpenFile(ref.path)
  }, [addOpenFile, focusPane, pane, setSelectedFile])

  useEffect(() => {
    if (!pendingReveal || selectedFile !== pendingReveal.path || !editorRef.current) return
    const editor = editorRef.current
    editor.setPosition({ lineNumber: pendingReveal.line, column: pendingReveal.column })
    editor.revealLineInCenter(pendingReveal.line)
    editor.focus()
    setPendingReveal(null)
  }, [editorContent, pendingReveal, selectedFile])

  const collectReferences = useCallback(async (word?: string) => {
    const identifier = word || currentIdentifier()
    if (!isValidIdentifier(identifier)) return []
    const position = currentPosition()
    if (workspacePath && selectedFile && hasLanguageService && position) {
      const exact = await window.api.lspReferences(workspacePath, selectedFile, position.line, position.column)
      if (Array.isArray(exact) && exact.length > 0) {
        setReferenceWord(identifier)
        setReferences(exact)
        return exact
      }
    }
    const refs = await findWorkspaceReferences(allFiles, window.api.readFile, identifier)
    setReferenceWord(identifier)
    setReferences(refs)
    return refs
  }, [allFiles, currentIdentifier, currentPosition, hasLanguageService, selectedFile, workspacePath])

  const handleGoToDefinition = useCallback(async () => {
    const editor = editorRef.current
    const word = currentIdentifier()
    if (!editor || !word) return
    const position = currentPosition()
    if (workspacePath && selectedFile && hasLanguageService && position) {
      const exact = await window.api.lspDefinition(workspacePath, selectedFile, position.line, position.column)
      if (exact && !('error' in exact)) {
        openReference(exact)
        return
      }
    }
    await editor.getAction('editor.action.revealDefinition')?.run()
    const refs = await collectReferences(word)
    const target = pickLikelyDefinition(refs, word)
    if (target) openReference(target)
  }, [collectReferences, currentIdentifier, currentPosition, hasLanguageService, openReference, selectedFile, workspacePath])

  const handleFindReferences = useCallback(async () => {
    const word = currentIdentifier()
    const refs = await collectReferences(word)
    if (word) {
      addTerminalEntry({
        id: Date.now().toString(),
        type: 'output',
        content: refs.length ? `Found ${refs.length} reference(s) for "${word}".` : `No references found for "${word}".`,
        timestamp: Date.now(),
      })
    }
  }, [addTerminalEntry, collectReferences, currentIdentifier])

  const handleRenameSymbol = useCallback(async () => {
    const from = currentIdentifier()
    if (!isValidIdentifier(from)) return
    const to = window.prompt(`Rename "${from}" to:`)?.trim()
    if (!to || to === from) return
    if (!isValidIdentifier(to)) {
      window.alert('Use a valid JavaScript/TypeScript-style identifier for workspace rename.')
      return
    }
    const refs = await collectReferences(from)
    const ok = window.confirm(`Rename ${refs.length} occurrence(s) of "${from}" to "${to}" across workspace text files?`)
    if (!ok) return
    const openSet = new Set(useStore.getState().openFiles)
    const readForRename = async (filePath: string) => {
      const tab = useStore.getState().openTabs[filePath]
      if (tab) return { content: tab.content }
      return window.api.readFile(filePath)
    }
    // Open tabs: update models and mark dirty. Closed files: write via guarded fs:writeFile.
    const writeForRename = async (filePath: string, next: string) => {
      if (openSet.has(filePath)) {
        applyTabEdit(filePath, next)
        setEditorModelContent(filePath, next)
        return { success: true as const }
      }
      return window.api.writeFile(filePath, next)
    }
    const result = await renameWorkspaceIdentifier(allFiles, readForRename, writeForRename, from, to)
    if ('error' in result) {
      addTerminalEntry({ id: Date.now().toString(), type: 'error', content: `Rename failed: ${result.error}`, timestamp: Date.now() })
      return
    }
    setReferences([])
    addTerminalEntry({
      id: Date.now().toString(),
      type: result.errors.length ? 'error' : 'success',
      content: `Renamed ${result.replacements} occurrence(s) in ${result.updatedFiles.length} file(s).${result.errors.length ? ` ${result.errors.length} file(s) failed.` : ''}`,
      timestamp: Date.now(),
    })
  }, [addTerminalEntry, allFiles, applyTabEdit, collectReferences, currentIdentifier])

  useEffect(() => {
    const onCommand = (event: Event) => {
      // Only the active pane handles editor commands.
      if (useStore.getState().activePane !== pane) return
      const command = event.type
      if (command === 'vd:code-save') void handleSave()
      if (command === 'vd:code-save-all') void handleSaveAll()
      if (command === 'vd:code-close-tab' && selectedFile) requestCloseTabs([selectedFile])
      if (command === 'vd:code-find') void editorRef.current?.getAction('actions.find')?.run()
      if (command === 'vd:code-replace') void editorRef.current?.getAction('editor.action.startFindReplaceAction')?.run()
      if (command === 'vd:code-select-all') void editorRef.current?.getAction('editor.action.selectAll')?.run()
      if (command === 'vd:code-definition') void handleGoToDefinition()
      if (command === 'vd:code-goto-line') void editorRef.current?.getAction('editor.action.gotoLine')?.run()
      if (command === 'vd:code-format-document') void editorRef.current?.getAction('editor.action.formatDocument')?.run()
    }
    const commands = ['vd:code-save', 'vd:code-save-all', 'vd:code-close-tab', 'vd:code-find', 'vd:code-replace', 'vd:code-select-all', 'vd:code-definition', 'vd:code-goto-line', 'vd:code-format-document']
    commands.forEach((command) => window.addEventListener(command, onCommand))
    return () => commands.forEach((command) => window.removeEventListener(command, onCommand))
  }, [handleGoToDefinition, handleSave, handleSaveAll, pane, requestCloseTabs, selectedFile])

  const ensureSelectedDirty = useCallback((filePath: string) => {
    if (!tabIsDirty(filePath)) useStore.getState().setFileDirty(true)
  }, [])

  const acceptInlineEdit = useCallback(async () => {
    if (!latestInlineEdit || !selectedFile) return
    applyTabEdit(selectedFile, latestInlineEdit.after)
    setEditorModelContent(selectedFile, latestInlineEdit.after)
    ensureSelectedDirty(selectedFile)
    removeFileEdit(latestInlineEdit.timestamp)
    setDismissedInlineHunks(new Set())
    addTerminalEntry({ id: Date.now().toString(), type: 'success', content: `Accepted inline edit: ${selectedFile}`, timestamp: Date.now() })
  }, [addTerminalEntry, applyTabEdit, ensureSelectedDirty, latestInlineEdit, removeFileEdit, selectedFile])

  const rejectInlineEdit = useCallback(async () => {
    if (!latestInlineEdit || !selectedFile) return
    applyTabEdit(selectedFile, latestInlineEdit.before)
    setEditorModelContent(selectedFile, latestInlineEdit.before)
    removeFileEdit(latestInlineEdit.timestamp)
    setDismissedInlineHunks(new Set())
    addTerminalEntry({ id: Date.now().toString(), type: 'success', content: `Rejected inline edit in buffer: ${selectedFile}`, timestamp: Date.now() })
  }, [addTerminalEntry, applyTabEdit, latestInlineEdit, removeFileEdit, selectedFile])

  const acceptInlineHunk = useCallback((hunk: InlineEditHunk) => {
    if (!latestInlineEdit || !selectedFile) return
    // Hunk accept keeps the proposed buffer content; force dirty without a disk write.
    if ((editorContent || '') !== latestInlineEdit.after) {
      applyTabEdit(selectedFile, latestInlineEdit.after)
      setEditorModelContent(selectedFile, latestInlineEdit.after)
    }
    ensureSelectedDirty(selectedFile)
    const remainingHunks = inlineEditHunks.filter((item) => item.id !== hunk.id)
    if (remainingHunks.length === 0) {
      removeFileEdit(latestInlineEdit.timestamp)
      setDismissedInlineHunks(new Set())
    } else {
      setDismissedInlineHunks((current) => new Set(current).add(hunk.id))
    }
    addTerminalEntry({ id: Date.now().toString(), type: 'success', content: `Accepted inline edit hunk: ${selectedFile}:${hunk.newStart}`, timestamp: Date.now() })
  }, [addTerminalEntry, applyTabEdit, editorContent, ensureSelectedDirty, inlineEditHunks, latestInlineEdit, removeFileEdit, selectedFile])

  const rejectInlineHunk = useCallback((hunk: InlineEditHunk) => {
    if (!latestInlineEdit || !selectedFile) return
    const nextContent = rejectInlineEditHunk(editorContent || latestInlineEdit.after, hunk)
    applyTabEdit(selectedFile, nextContent)
    setEditorModelContent(selectedFile, nextContent)
    const remainingHunks = inlineEditHunks.filter((item) => item.id !== hunk.id)
    if (remainingHunks.length === 0) {
      removeFileEdit(latestInlineEdit.timestamp)
      setDismissedInlineHunks(new Set())
    } else {
      setDismissedInlineHunks((current) => new Set(current).add(hunk.id))
    }
    addTerminalEntry({ id: Date.now().toString(), type: 'success', content: `Rejected inline edit hunk in buffer: ${selectedFile}:${hunk.newStart}`, timestamp: Date.now() })
  }, [addTerminalEntry, applyTabEdit, editorContent, inlineEditHunks, latestInlineEdit, removeFileEdit, selectedFile])

  const openSelectionEditBar = useCallback((): boolean => {
    if (useStore.getState().settings.selectionEditEnabled !== true) return false
    const editor = editorRef.current
    const model = editor?.getModel?.()
    if (!editor || !model || !selectedFile) return false
    const target = resolveSelectionTarget(model as any, (editor.getSelection?.() ?? null) as SelectionRange | null)
    if (!target) return false
    const context = selectionEditContext(model as any, target.range)
    let top = 8
    let left = 8
    try {
      const pos = editor.getScrolledVisiblePosition?.({
        lineNumber: target.range.startLineNumber,
        column: target.range.startColumn,
      } as any)
      if (pos && Number.isFinite(pos.top) && Number.isFinite(pos.left)) {
        top = Math.max(4, Math.min(pos.top + 18, 500))
        left = Math.max(4, Math.min(pos.left, 320))
      }
    } catch { /* keep the fallback anchor */ }
    selectionEditTokenRef.current += 1
    selectionEditPendingRef.current = false
    selectionEditBufferRef.current = []
    selectionEditRequestRef.current = null
    setSelectionEdit({
      stage: 'prompt',
      instruction: '',
      mode: target.mode,
      range: target.range,
      before: target.text,
      contextBefore: context.before,
      contextAfter: context.after,
      path: selectedFile,
      language,
      versionId: Number(model.getAlternativeVersionId?.() ?? 0),
      originalContent: String(model.getValue?.() ?? ''),
      requestId: null,
      raw: '',
      proposed: target.text,
      hunks: [],
      error: '',
      stale: false,
      top,
      left,
    })
    return true
  }, [language, selectedFile])

  const closeSelectionEdit = useCallback(() => {
    const requestId = selectionEditRequestRef.current
    selectionEditTokenRef.current += 1
    selectionEditPendingRef.current = false
    selectionEditBufferRef.current = []
    selectionEditRequestRef.current = null
    if (requestId) { void window.api.aiSelectionEditCancel?.(requestId) }
    setSelectionEdit(null)
  }, [])

  const applySelectionEditStreamEvent = useCallback((event: SelectionEditStreamPayload) => {
    if (!event?.requestId) return
    const requestId = event.requestId
    if (event.type === 'done' || event.type === 'error' || event.type === 'cancelled') {
      if (selectionEditRequestRef.current === requestId) selectionEditRequestRef.current = null
    }
    setSelectionEdit((current) => {
      if (!current || current.requestId !== requestId) return current
      if (event.type === 'chunk') {
        const raw = current.raw + String(event.text || '')
        const proposed = cleanSelectionEditText(raw)
        return { ...current, raw, proposed, hunks: buildInlineEditHunks(current.before, proposed) }
      }
      if (event.type === 'done') {
        const finalRaw = typeof event.text === 'string' && event.text.length > 0 ? event.text : current.raw
        if (!String(finalRaw || '').trim()) return null
        const proposed = cleanSelectionEditText(finalRaw)
        return { ...current, stage: 'preview', requestId: null, raw: finalRaw, proposed, hunks: buildInlineEditHunks(current.before, proposed), error: '' }
      }
      if (event.type === 'error') {
        return { ...current, stage: 'preview', requestId: null, error: (event.error || 'Selection edit failed.').slice(0, 300) }
      }
      if (event.type === 'cancelled') {
        return null
      }
      return current
    })
  }, [])

  const startSelectionEditRequest = useCallback(async (session: SelectionEditSession) => {
    const settings = useStore.getState().settings
    const gate = activeSelectionEditProvider(settings)
    if (!gate.ok) {
      const error = gate.reason === 'remote-not-allowed'
        ? 'Remote providers are off. Turn on "Allow non-local selection edit providers" in Settings.'
        : gate.reason === 'no-provider'
          ? 'Select a model provider first.'
          : 'Selection edit is off.'
      setSelectionEdit((current) => current ? { ...current, stage: 'prompt', error } : current)
      return
    }
    if (!canRequestSelectionEdit(settings, session.path)) {
      setSelectionEdit((current) => current ? { ...current, stage: 'prompt', error: 'Selection edits are not available for this file.' } : current)
      return
    }
    const token = selectionEditTokenRef.current + 1
    selectionEditTokenRef.current = token
    selectionEditPendingRef.current = true
    selectionEditBufferRef.current = []
    selectionEditRequestRef.current = null
    setSelectionEdit({ ...session, stage: 'streaming', requestId: null, raw: '', proposed: session.before, hunks: [], error: '', stale: false })
    try {
      const result = await window.api.aiSelectionEdit({
        path: session.path,
        language: session.language,
        selection: session.before,
        before: session.contextBefore,
        after: session.contextAfter,
        instruction: session.instruction.trim(),
      })
      const requestId = String(result?.requestId || '')
      if (token !== selectionEditTokenRef.current) {
        // The bar closed or a new session started before the reply arrived: cancel and drop it.
        if (requestId) { void window.api.aiSelectionEditCancel?.(requestId) }
        return
      }
      if (!requestId) {
        selectionEditPendingRef.current = false
        selectionEditBufferRef.current = []
        setSelectionEdit((current) => current && current.stage === 'streaming' ? { ...current, stage: 'prompt', error: 'Selection edit did not start.' } : current)
        return
      }
      selectionEditRequestRef.current = requestId
      selectionEditPendingRef.current = false
      setSelectionEdit((current) => current && current.stage === 'streaming' ? { ...current, requestId } : current)
      const buffered = selectionEditBufferRef.current
      selectionEditBufferRef.current = []
      for (const event of buffered) applySelectionEditStreamEvent(event)
    } catch (error) {
      if (token !== selectionEditTokenRef.current) return
      selectionEditPendingRef.current = false
      selectionEditBufferRef.current = []
      setSelectionEdit((current) => current && current.stage === 'streaming'
        ? { ...current, stage: 'prompt', error: (error instanceof Error ? error.message : 'Selection edit failed.').slice(0, 300) }
        : current)
    }
  }, [applySelectionEditStreamEvent])

  const applySelectionEditText = useCallback((session: SelectionEditSession, text: string): boolean => {
    const model = editorRef.current?.getModel?.() as any
    const stale = !model
      || selectedFile !== session.path
      || (typeof model.getValue === 'function' && String(model.getValue()) !== session.originalContent)
      || (typeof model.getAlternativeVersionId === 'function' && Number(model.getAlternativeVersionId()) !== session.versionId)
      || (typeof model.getValueInRange === 'function' && String(model.getValueInRange(session.range)) !== session.before)
    if (stale) {
      setSelectionEdit((current) => current && current.path === session.path
        ? { ...current, stale: true, error: 'file changed, retry' }
        : current)
      return false
    }
    if (text === session.before) {
      selectionEditRequestRef.current = null
      setSelectionEdit(null)
      return true
    }
    // One edit operation inside one undo stop: Ctrl+Z restores the pre-edit text.
    if (typeof model.pushStackElement === 'function') model.pushStackElement()
    if (typeof model.pushEditOperations === 'function') {
      model.pushEditOperations([], [{ range: session.range, text, forceMoveMarkers: true }], () => null)
    } else {
      model.setValue?.(text)
    }
    if (typeof model.pushStackElement === 'function') model.pushStackElement()
    applyTabEdit(session.path, String(model.getValue?.() ?? text))
    ensureSelectedDirty(session.path)
    selectionEditRequestRef.current = null
    setSelectionEdit(null)
    return true
  }, [applyTabEdit, ensureSelectedDirty, selectedFile])

  const acceptSelectionEditHunk = useCallback((hunk: InlineEditHunk) => {
    if (!selectionEdit || selectionEdit.stage !== 'preview') return
    const remaining = selectionEdit.hunks.filter((item) => item.id !== hunk.id)
    if (remaining.length === 0) {
      applySelectionEditText(selectionEdit, selectionEdit.proposed)
      return
    }
    setSelectionEdit({ ...selectionEdit, hunks: remaining })
  }, [applySelectionEditText, selectionEdit])

  const rejectSelectionEditHunk = useCallback((hunk: InlineEditHunk) => {
    if (!selectionEdit || selectionEdit.stage !== 'preview') return
    const proposed = rejectInlineEditHunk(selectionEdit.proposed, hunk)
    const remaining = selectionEdit.hunks.filter((item) => item.id !== hunk.id)
    if (remaining.length === 0) {
      applySelectionEditText(selectionEdit, proposed)
      return
    }
    setSelectionEdit({ ...selectionEdit, proposed, hunks: remaining })
  }, [applySelectionEditText, selectionEdit])

  const acceptAllSelectionEditHunks = useCallback(() => {
    if (!selectionEdit || selectionEdit.stage !== 'preview') return
    applySelectionEditText(selectionEdit, selectionEdit.proposed)
  }, [applySelectionEditText, selectionEdit])

  const retrySelectionEdit = useCallback(() => {
    if (!selectionEdit || !selectedFile) return
    const editor = editorRef.current
    const model = editor?.getModel?.()
    if (!editor || !model) return
    const target = resolveSelectionTarget(model as any, (editor.getSelection?.() ?? null) as SelectionRange | null)
    if (!target) return
    const context = selectionEditContext(model as any, target.range)
    const fresh: SelectionEditSession = {
      ...selectionEdit,
      stage: 'prompt',
      mode: target.mode,
      range: target.range,
      before: target.text,
      contextBefore: context.before,
      contextAfter: context.after,
      path: selectedFile,
      language,
      versionId: Number(model.getAlternativeVersionId?.() ?? 0),
      originalContent: String(model.getValue?.() ?? ''),
      requestId: null,
      raw: '',
      proposed: target.text,
      hunks: [],
      error: '',
      stale: false,
    }
    void startSelectionEditRequest(fresh)
  }, [language, selectedFile, selectionEdit, startSelectionEditRequest])

  useEffect(() => {
    const unsubscribe = window.api.onSelectionEditStream?.((event) => {
      if (!event?.requestId) return
      const knownId = selectionEditRequestRef.current
      if (knownId === null && selectionEditPendingRef.current) {
        // Events can arrive before the invoke reply sets the requestId: hold them and replay in order.
        const buffer = selectionEditBufferRef.current
        if (buffer.length < 500) buffer.push(event)
        return
      }
      if (knownId !== event.requestId) return
      applySelectionEditStreamEvent(event)
    })
    return () => { unsubscribe?.() }
  }, [applySelectionEditStreamEvent])

  const selectionEditOpen = selectionEdit !== null

  useEffect(() => {
    if (!selectionEditOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeSelectionEdit()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [closeSelectionEdit, selectionEditOpen])

  useEffect(() => {
    if (!selectionEdit) return
    if (selectionEdit.path === selectedFile) return
    closeSelectionEdit()
  }, [closeSelectionEdit, selectedFile, selectionEdit])

  useEffect(() => () => {
    const requestId = selectionEditRequestRef.current
    selectionEditTokenRef.current += 1
    selectionEditPendingRef.current = false
    selectionEditBufferRef.current = []
    selectionEditRequestRef.current = null
    if (requestId) { void window.api.aiSelectionEditCancel?.(requestId) }
  }, [])

  useEffect(() => {
    const onSelectionEditCommand = () => {
      if (useStore.getState().activePane !== pane) return
      openSelectionEditBar()
    }
    window.addEventListener('vd:code-selection-edit', onSelectionEditCommand)
    return () => window.removeEventListener('vd:code-selection-edit', onSelectionEditCommand)
  }, [openSelectionEditBar, pane])

  useEffect(() => {
    let cancelled = false
    if (pane !== 'primary') return
    if (!workspacePath || !selectedFile || !hasLanguageService) {
      setDiagnostics([])
      return
    }
    const timer = window.setTimeout(() => {
      window.api.lspDiagnostics(workspacePath, selectedFile).then((next) => {
        if (!cancelled && Array.isArray(next)) setDiagnostics(next)
      })
    }, 300)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [fileContent, hasLanguageService, pane, selectedFile, workspacePath])

  const handleEditorMount = useCallback((editor: Monaco.editor.IStandaloneCodeEditor, monaco: typeof Monaco) => {
    editorRef.current = editor
    setMonacoApi(monaco)
    ensureInlineCompletionsProvider(monaco)
    if (selectedFile) {
      const tab = useStore.getState().openTabs[selectedFile]
      const model = ensureEditorModel(selectedFile, tab?.content ?? editorContent, language)
      if (model) {
        editor.setModel(model)
        if (tab && tab.savedAltVersionId == null && !isTabDirty(tab)) {
          setTabSavedAltVersion(selectedFile, model.getAlternativeVersionId())
        }
      }
    }
    editor.onDidChangeCursorPosition((event) => {
      if (useStore.getState().activePane !== pane) return
      window.dispatchEvent(new CustomEvent('vd:cursor-position', {
        detail: { line: event.position.lineNumber, column: event.position.column },
      }))
    })
    if (pane === 'primary') {
    completionProviderRef.current?.dispose()
    completionProviderRef.current = monaco.languages.registerCompletionItemProvider(language, {
      triggerCharacters: ['.', '/', '-', '_'],
      provideCompletionItems(model, position) {
        if (!completionEnabledRef.current) return { suggestions: [] }
        const word = model.getWordUntilPosition(position)
        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        }
        const prefix = word.word.toLowerCase()
        const suggestions = filterCompletionWords(completionWordsRef.current, prefix)
          .map((item) => ({
            label: item,
            kind: monaco.languages.CompletionItemKind.Text,
            insertText: item,
            range,
            detail: 'PIT Agent workspace',
            sortText: item.toLowerCase().startsWith(prefix) ? `0${item}` : `1${item}`,
          }))
        return { suggestions }
      },
    })
    }
    editor.addAction({
      id: 'vd.goToDefinition',
      label: 'PIT Agent: Go to Definition',
      keybindings: [monaco.KeyCode.F12],
      run: () => { void handleGoToDefinition() },
    })
    editor.addAction({
      id: 'vd.findWorkspaceReferences',
      label: 'PIT Agent: Find Workspace References',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.F12],
      run: () => { void handleFindReferences() },
    })
    editor.addAction({
      id: 'vd.renameWorkspaceSymbol',
      label: 'PIT Agent: Rename Workspace Symbol',
      keybindings: [monaco.KeyCode.F2],
      run: () => { void handleRenameSymbol() },
    })
  }, [editorContent, handleFindReferences, handleGoToDefinition, handleRenameSymbol, language, pane, selectedFile, setTabSavedAltVersion])

  useEffect(() => () => {
    if (pane !== 'primary') return
    completionProviderRef.current?.dispose()
    completionProviderRef.current = null
  }, [pane])

  useEffect(() => {
    if (pane !== 'primary') return
    registerDeletePromptHandler((filePath) => new Promise<'keep' | 'close'>((resolve) => {
      setClosePrompt({ paths: [filePath], mode: 'delete', resolveDelete: resolve })
    }))
    return () => registerDeletePromptHandler(null)
  }, [pane])

  const resolveClosePrompt = async (choice: 'save' | 'discard' | 'cancel') => {
    if (!closePrompt) return
    const { paths, mode, resolveDelete } = closePrompt
    if (mode === 'delete') {
      if (choice === 'discard') {
        finishCloseTabs(paths)
        resolveDelete?.('close')
      } else {
        resolveDelete?.('keep')
      }
      setClosePrompt(null)
      return
    }
    if (choice === 'cancel') {
      setClosePrompt(null)
      return
    }
    if (choice === 'save') {
      for (const filePath of paths) {
        if (!tabIsDirty(filePath)) continue
        const result = await savePath(filePath)
        if (!result.ok) {
          addTerminalEntry({ id: Date.now().toString(), type: 'error', content: `Close save failed for ${filePath}: ${result.error}`, timestamp: Date.now() })
          return
        }
      }
      finishCloseTabs(paths)
      setClosePrompt(null)
      return
    }
    if (choice === 'discard') {
      finishCloseTabs(paths)
      setClosePrompt(null)
    }
  }

  const handleDrop = (event: React.DragEvent) => {
    event.preventDefault()
    const dragged = event.dataTransfer?.getData('text/plain') || ''
    if (!dragged) return
    const state = useStore.getState()
    if (!state.openFiles.includes(dragged)) return
    if (pane === 'secondary' && state.editorSplit === 'none') return
    setPaneFile(pane, dragged)
    focusPane(pane)
  }

  return (
    <div
      className={`vd-editor-pane ${isActivePane ? 'is-active' : ''}`}
      role="region"
      aria-label={pane === 'primary' ? 'Editor pane 1' : 'Editor pane 2'}
      onMouseDownCapture={() => focusPane(pane)}
      onFocusCapture={() => focusPane(pane)}
      onKeyDownCapture={(event) => {
        // Ctrl+K with editor focus and Edit selection with AI on: open the prompt bar, not the palette.
        if (event.defaultPrevented) return
        if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
        if (event.key.toLowerCase() !== 'k') return
        if (useStore.getState().settings.selectionEditEnabled !== true) return
        if (editorRef.current?.hasTextFocus?.() !== true) return
        event.preventDefault()
        event.stopPropagation()
        focusPane(pane)
        openSelectionEditBar()
      }}
      onDragOver={(event) => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move' }}
      onDrop={handleDrop}
      style={{ display: 'flex', flexDirection: 'column', height: '100%' }}
    >
      {closePrompt && (isActivePane || closePrompt.mode === 'delete') && (
        <div className="vd-scheduled-approval-overlay" role="presentation">
          <div
            ref={closeDialogRef}
            className="vd-scheduled-approval-card"
            role="dialog"
            aria-modal="true"
            aria-label={closePrompt.mode === 'delete' ? 'Delete open file' : 'Unsaved changes'}
          >
            <h2>{closePrompt.mode === 'delete' ? 'Delete open file' : 'Unsaved changes'}</h2>
            <p>
              {closePrompt.mode === 'delete'
                ? 'Keep the buffer as an unsaved tab, or close it.'
                : `Save changes to ${closePrompt.paths.map((path) => path.split(/[/\\]/).pop()).join(', ')}?`}
            </p>
            <div className="pit-settings-control">
              {closePrompt.mode === 'delete' ? (
                <>
                  <button type="button" onClick={() => { void resolveClosePrompt('cancel') }}>Keep as unsaved</button>
                  <button type="button" onClick={() => { void resolveClosePrompt('discard') }}>Close</button>
                </>
              ) : (
                <>
                  <button type="button" onClick={() => { void resolveClosePrompt('save') }}>Save</button>
                  <button type="button" onClick={() => { void resolveClosePrompt('discard') }}>Don't save</button>
                  <button type="button" onClick={() => { void resolveClosePrompt('cancel') }}>Cancel</button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Tab bar */}
      {openFiles.length > 0 && (
        <div role="tablist" aria-label={pane === 'primary' ? 'Editor pane 1 tabs' : 'Editor pane 2 tabs'} style={{
          display: 'flex',
          background: 'var(--bg-secondary)',
          borderBottom: '1px solid var(--border)',
          overflow: 'auto',
          height: 36,
          flexShrink: 0,
        }}>
          {openFiles.map((filePath) => {
            const isActive = selectedFile === filePath
            const dirty = tabIsDirty(filePath)
            return (
              <div
                key={filePath}
                role="tab"
                aria-selected={isActive}
                draggable
                onDragStart={(e) => { e.dataTransfer?.setData('text/plain', filePath); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move' }}
                onClick={() => handleTabClick(filePath)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '0 12px',
                  fontSize: 12,
                  cursor: 'pointer',
                  borderRight: '1px solid var(--border)',
                  background: isActive ? 'var(--bg-primary)' : 'transparent',
                  color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                  whiteSpace: 'nowrap',
                  minWidth: 0,
                  borderBottom: isActive ? '2px solid var(--accent)' : '2px solid transparent',
                }}
              >
                <span>{getIcon(filePath)}</span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {filePath.split(/[/\\]/).pop()}
                </span>
                {(() => {
                  const badge = rootBadgeForPath(filePath, workspaceRoots || [], openFiles)
                  return badge ? <span
                    className="vd-tab-root-badge"
                    title={`Workspace root: ${badge}`}
                    style={{ fontSize: 10, padding: '0 4px', borderRadius: 4, background: 'var(--bg-tertiary)', color: 'var(--text-secondary)' }}
                  >{badge}</span> : null
                })()}
                {dirty && <span aria-label="Unsaved changes" title="Unsaved changes" style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--warning)' }} />}
                <button
                  type="button"
                  aria-label={`Close ${filePath.split(/[/\\]/).pop()}`}
                  onClick={(e) => handleCloseTab(e, filePath)}
                  style={{
                    fontSize: 14, opacity: 0.5, padding: '0 2px', borderRadius: 3, border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer',
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; e.currentTarget.style.background = 'var(--bg-tertiary)' }}
                  onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.5'; e.currentTarget.style.background = 'transparent' }}
                >
                  ×
                </button>
              </div>
            )
          })}
        </div>
      )}

      {/* Editor toolbar */}
      {selectedFile && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '4px 12px',
          background: 'var(--bg-secondary)',
          borderBottom: '1px solid var(--border)',
          fontSize: 12,
          color: 'var(--text-muted)',
          flexShrink: 0,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontFamily: 'monospace' }}>{selectedFile}</span>
            {selectedDirty && (
              <span style={{
                width: 8, height: 8, borderRadius: '50%',
                background: 'var(--warning)',
              }} title="Unsaved changes" />
            )}
            {dirtyCount > 0 && <span aria-label={`${dirtyCount} unsaved files`}>{dirtyCount} unsaved</span>}
            {saveAllStatus && <span>{saveAllStatus}</span>}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn btn-sm" onClick={handleGoToDefinition} title="Go to definition (F12)">
              Def
            </button>
            <button className="btn btn-sm" onClick={handleFindReferences} title="Find workspace references (Ctrl+Shift+F12)">
              Refs
            </button>
            <button className="btn btn-sm" onClick={handleRenameSymbol} title="Rename exact identifier across workspace text files (F2)">
              Rename
            </button>
            {selectedDirty && (
              <button className="btn btn-sm btn-success" onClick={() => { void handleSave() }}>
                💾 Save
              </button>
            )}
            {dirtyCount > 1 && (
              <button className="btn btn-sm" onClick={() => { void handleSaveAll() }} title="Save all dirty tabs">
                Save all
              </button>
            )}
            <button className="btn btn-sm" onClick={() => window.api.showItemInFolder(selectedFile)} aria-label="Show in Explorer" title="Show in Explorer">
              📁
            </button>
          </div>
        </div>
      )}

      {references.length > 0 && (
        <div style={{
          maxHeight: 160,
          overflow: 'auto',
          background: 'var(--bg-secondary)',
          borderBottom: '1px solid var(--border)',
          flexShrink: 0,
        }}>
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '6px 10px',
            fontSize: 12,
            color: 'var(--text-muted)',
            borderBottom: '1px solid var(--border)',
          }}>
            <span>{references.length} reference(s) for <strong style={{ color: 'var(--text-primary)' }}>{referenceWord}</strong></span>
            <button className="btn btn-sm" onClick={() => setReferences([])}>Close</button>
          </div>
          {references.slice(0, 80).map((ref, index) => (
            <button
              key={`${ref.path}:${ref.line}:${ref.column}:${index}`}
              onClick={() => openReference(ref)}
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                padding: '6px 10px',
                border: 'none',
                borderBottom: '1px solid var(--border)',
                background: 'transparent',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                fontFamily: 'inherit',
                fontSize: 12,
              }}
            >
              <span style={{ color: 'var(--accent)' }}>{ref.path}:{ref.line}:{ref.column}</span>
              <span style={{ marginLeft: 8, fontFamily: 'monospace' }}>{ref.preview}</span>
            </button>
          ))}
        </div>
      )}

      {diagnostics.length > 0 && (
        <div style={{
          maxHeight: 130,
          overflow: 'auto',
          background: 'var(--bg-secondary)',
          borderBottom: '1px solid var(--border)',
          flexShrink: 0,
        }}>
          <div style={{ padding: '6px 10px', fontSize: 12, color: 'var(--text-muted)', borderBottom: '1px solid var(--border)' }}>
            TypeScript diagnostics
          </div>
          {diagnostics.slice(0, 40).map((diag, index) => (
            <button
              key={`${diag.path}:${diag.line}:${diag.column}:${index}`}
              onClick={() => openReference(diag)}
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                padding: '6px 10px',
                border: 'none',
                borderBottom: '1px solid var(--border)',
                background: 'transparent',
                color: diag.severity === 'error' ? 'var(--error)' : diag.severity === 'warning' ? 'var(--warning)' : 'var(--text-secondary)',
                cursor: 'pointer',
                fontFamily: 'inherit',
                fontSize: 12,
              }}
            >
              <span>{diag.line}:{diag.column}</span>
              <span style={{ marginLeft: 8 }}>{diag.message}</span>
            </button>
          ))}
        </div>
      )}

      {latestInlineEdit && latestInlineEditSummary && (
        <div style={{
          background: 'var(--accent-soft)',
          borderBottom: '1px solid var(--accent-border)',
          padding: '8px 10px',
          flexShrink: 0,
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Inline edit proposal: {latestInlineEditSummary.changedLines} changed line(s)
              {latestInlineEditSummary.addedLines ? `, +${latestInlineEditSummary.addedLines}` : ''}
              {latestInlineEditSummary.removedLines ? `, -${latestInlineEditSummary.removedLines}` : ''}
              {inlineEditHunks.length ? ` across ${inlineEditHunks.length} hunk(s)` : ''}
            </span>
            <span style={{ display: 'flex', gap: 6 }}>
              <button className="btn btn-sm btn-success" onClick={acceptInlineEdit}>Accept all</button>
              <button className="btn btn-sm" onClick={rejectInlineEdit}>Reject all</button>
            </span>
          </div>
          <div style={{ display: 'grid', gap: 6, maxHeight: 240, overflow: 'auto' }}>
            {inlineEditHunks.slice(0, 8).map((hunk) => (
              <div key={hunk.id} style={{
                border: '1px solid var(--border)',
                borderRadius: 6,
                background: 'var(--bg-primary)',
                overflow: 'hidden',
              }}>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 8,
                  alignItems: 'center',
                  padding: '5px 7px',
                  borderBottom: '1px solid var(--border)',
                }}>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    Lines {hunk.newEnd >= hunk.newStart ? `${hunk.newStart}-${hunk.newEnd}` : `${hunk.newStart}`}
                  </span>
                  <span style={{ display: 'flex', gap: 5 }}>
                    <button className="btn btn-sm btn-success" onClick={() => acceptInlineHunk(hunk)}>Accept hunk</button>
                    <button className="btn btn-sm" onClick={() => rejectInlineHunk(hunk)}>Reject hunk</button>
                  </span>
                </div>
                <pre style={{
                  margin: 0,
                  maxHeight: 115,
                  overflow: 'auto',
                  padding: '6px 7px',
                  color: 'var(--text-muted)',
                  fontSize: 11,
                  fontFamily: "'JetBrains Mono', monospace",
                  whiteSpace: 'pre',
                }}>{hunk.preview}</pre>
              </div>
            ))}
            {inlineEditHunks.length > 8 && (
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {inlineEditHunks.length - 8} more hunk(s). Accept or reject visible hunks to continue reviewing.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Monaco Editor (lazy-loaded) */}
      <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {selectionEdit && (
        <div
          data-testid="selection-edit-bar"
          role="dialog"
          aria-label="Selection edit"
          style={{
            position: 'absolute',
            top: selectionEdit.top,
            left: selectionEdit.left,
            right: 10,
            zIndex: 25,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: 8,
            borderRadius: 8,
            border: '1px solid var(--accent-border)',
            background: 'var(--bg-secondary)',
            boxShadow: '0 12px 32px rgba(0,0,0,0.45)',
            maxHeight: '70%',
            overflow: 'auto',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {selectionEdit.mode === 'selection'
                ? `Edit selection (${selectionEdit.range.startLineNumber === selectionEdit.range.endLineNumber ? `line ${selectionEdit.range.startLineNumber}` : `lines ${selectionEdit.range.startLineNumber}-${selectionEdit.range.endLineNumber}`})`
                : `No selection: editing current line (line ${selectionEdit.range.startLineNumber})`}
            </span>
            <button type="button" className="btn btn-sm" aria-label="Close selection edit" onClick={closeSelectionEdit}>Close</button>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              aria-label="Selection edit instruction"
              placeholder="Describe the edit..."
              value={selectionEdit.instruction}
              disabled={selectionEdit.stage === 'streaming'}
              autoFocus
              onChange={(event) => {
                const value = event.target.value
                setSelectionEdit((current) => current ? { ...current, instruction: value, error: '' } : current)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSelectionEdit(); return }
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  if (selectionEdit.stage === 'prompt' && selectionEdit.instruction.trim()) void startSelectionEditRequest(selectionEdit)
                }
              }}
              style={{ flex: 1, minWidth: 0, padding: '5px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg-primary)', color: 'var(--text-primary)', fontSize: 12 }}
            />
            {selectionEdit.stage === 'prompt' && (
              <button type="button" className="btn btn-sm btn-primary" disabled={!selectionEdit.instruction.trim()} onClick={() => { void startSelectionEditRequest(selectionEdit) }}>Generate</button>
            )}
            {selectionEdit.stage === 'streaming' && (
              <button type="button" className="btn btn-sm" onClick={closeSelectionEdit}>Cancel</button>
            )}
          </div>
          {selectionEdit.error && (
            <div role="alert" style={{ fontSize: 12, color: selectionEdit.stale ? 'var(--warning)' : 'var(--error)', display: 'flex', gap: 8, alignItems: 'center' }}>
              <span>{selectionEdit.error}</span>
              {selectionEdit.stale && <button type="button" className="btn btn-sm" onClick={retrySelectionEdit}>Retry</button>}
            </div>
          )}
          {selectionEdit.stage !== 'prompt' && (
            <div data-testid="selection-edit-diff" style={{ display: 'grid', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {selectionEdit.stage === 'streaming'
                    ? 'Generating diff...'
                    : `${selectionEdit.hunks.length} hunk(s) remaining`}
                </span>
                {selectionEdit.stage === 'preview' && (
                  <span style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="btn btn-sm btn-success" disabled={selectionEdit.stale || selectionEdit.hunks.length === 0} onClick={acceptAllSelectionEditHunks}>Accept all</button>
                    <button type="button" className="btn btn-sm" onClick={closeSelectionEdit}>Reject all</button>
                  </span>
                )}
              </div>
              {selectionEdit.hunks.map((hunk) => (
                <div key={hunk.id} style={{ border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg-primary)', overflow: 'hidden' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', padding: '4px 7px', borderBottom: '1px solid var(--border)' }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      Lines {hunk.newEnd >= hunk.newStart ? `${hunk.newStart}-${hunk.newEnd}` : `${hunk.newStart}`}
                    </span>
                    {selectionEdit.stage === 'preview' && (
                      <span style={{ display: 'flex', gap: 5 }}>
                        <button type="button" className="btn btn-sm btn-success" disabled={selectionEdit.stale} onClick={() => acceptSelectionEditHunk(hunk)}>Accept hunk</button>
                        <button type="button" className="btn btn-sm" disabled={selectionEdit.stale} onClick={() => rejectSelectionEditHunk(hunk)}>Reject hunk</button>
                      </span>
                    )}
                  </div>
                  <pre style={{
                    margin: 0, maxHeight: 130, overflow: 'auto', padding: '6px 7px', color: 'var(--text-muted)',
                    fontSize: 11, fontFamily: "'JetBrains Mono', monospace", whiteSpace: 'pre',
                  }}>{hunk.preview}</pre>
                </div>
              ))}
              {selectionEdit.stage === 'preview' && selectionEdit.hunks.length === 0 && !selectionEdit.stale && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No changes proposed.</div>
              )}
            </div>
          )}
        </div>
      )}
      {selectedFile && languageReady ? (
        <Suspense fallback={<div style={{ padding: 20, color: 'var(--text-muted)' }}>Loading editor...</div>}>
        <Editor
          language={language}
          defaultValue={editorContent}
          keepCurrentModel
          onMount={handleEditorMount}
          onChange={(val) => {
            if (!selectedFile || isModelChangeSuppressed()) return
            applyTabEdit(selectedFile, val || '')
          }}
          theme={monacoTheme}
          options={{
            fontSize: 13,
            fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
            minimap: { enabled: true, maxColumn: 80 },
            padding: { top: 8 },
            scrollBeyondLastLine: false,
            automaticLayout: true,
            wordWrap: 'on',
            bracketPairColorization: { enabled: true },
            guides: { bracketPairs: true },
            renderWhitespace: 'selection',
            tabSize: 2,
            smoothScrolling: true,
            cursorBlinking: 'smooth',
            cursorSmoothCaretAnimation: 'on',
            folding: true,
            formatOnPaste: true,
            quickSuggestions: { other: settings.autocompleteEnabled === true, comments: false, strings: false },
            suggestOnTriggerCharacters: settings.autocompleteEnabled === true,
            tabCompletion: settings.autocompleteEnabled === true ? 'on' : 'off',
            wordBasedSuggestions: settings.autocompleteEnabled === true ? 'matchingDocuments' : 'off',
            inlineSuggest: { enabled: settings.inlineSuggestionsEnabled === true },
            lineNumbers: 'on',
            glyphMargin: false,
            renderLineHighlight: 'all',
            scrollbar: {
              verticalScrollbarSize: 8,
              horizontalScrollbarSize: 8,
            },
          }}
          loading={
            <div className="empty-state" style={{ height: '100%' }}>
              <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>Loading editor...</div>
            </div>
          }
        />
        </Suspense>
      ) : selectedFile ? (
        <div className="empty-state" style={{ flex: 1 }}>
          <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>Loading {language} support...</div>
        </div>
      ) : (
        <div className="empty-state" style={{ flex: 1 }}>
          <div className="empty-state-icon">📝</div>
          <div className="empty-state-text">Open a file to start editing</div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'center', lineHeight: 1.6 }}>
            Files open as tabs · <kbd>Ctrl+S</kbd> to save · <kbd>Ctrl+W</kbd> to close<br />
            Use the file browser or <kbd>Ctrl+P</kbd> to find files
          </div>
        </div>
      )}
      </div>
    </div>
  )
}
