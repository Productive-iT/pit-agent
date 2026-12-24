/**
 * Per-path Monaco model registry so undo/history survives tab switches.
 */
import type * as Monaco from 'monaco-editor'

let monacoApi: typeof Monaco | null = null
const models = new Map<string, Monaco.editor.ITextModel>()
let suppressChange = false

export function setMonacoApi(api: typeof Monaco): void {
  monacoApi = api
}

export function isModelChangeSuppressed(): boolean {
  return suppressChange
}

export function ensureEditorModel(path: string, content: string, language: string): Monaco.editor.ITextModel | null {
  if (!monacoApi) return null
  const existing = models.get(path)
  if (existing && !existing.isDisposed()) {
    const lang = existing.getLanguageId()
    if (lang !== language) monacoApi.editor.setModelLanguage(existing, language)
    return existing
  }
  const uri = monacoApi.Uri.parse(`pit-tab://${encodeURIComponent(path)}`)
  const prior = monacoApi.editor.getModel(uri)
  if (prior && !prior.isDisposed()) {
    models.set(path, prior)
    return prior
  }
  const model = monacoApi.editor.createModel(content, language, uri)
  models.set(path, model)
  return model
}

export function setEditorModelContent(path: string, content: string): void {
  const model = models.get(path)
  if (!model || model.isDisposed()) return
  if (model.getValue() === content) return
  suppressChange = true
  try {
    model.setValue(content)
  } finally {
    suppressChange = false
  }
}

export function retargetEditorModel(oldPath: string, newPath: string, language: string): void {
  const model = models.get(oldPath)
  if (!model || model.isDisposed()) {
    models.delete(oldPath)
    return
  }
  models.delete(oldPath)
  if (!monacoApi) {
    models.set(newPath, model)
    return
  }
  const content = model.getValue()
  model.dispose()
  const next = ensureEditorModel(newPath, content, language)
  if (next) models.set(newPath, next)
}

export function disposeEditorModel(path: string): void {
  const model = models.get(path)
  models.delete(path)
  if (model && !model.isDisposed()) model.dispose()
}

export function disposeAllEditorModels(): void {
  for (const path of [...models.keys()]) disposeEditorModel(path)
}

export function getEditorModel(path: string): Monaco.editor.ITextModel | undefined {
  const model = models.get(path)
  if (!model || model.isDisposed()) {
    models.delete(path)
    return undefined
  }
  return model
}

/** Reverse lookup: the workspace path for a Monaco model instance. */
export function getEditorModelPath(model: unknown): string | undefined {
  for (const [path, entry] of models) {
    if (entry === model) return path
  }
  return undefined
}
