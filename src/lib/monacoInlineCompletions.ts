/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * One Monaco inline completions provider for all languages and both split panes (#86).
 * The provider is registered with the wildcard language selector and calls the
 * main-process IPC bridge.
 */
import type * as Monaco from 'monaco-editor'
import { useStore } from '../store'
import { getEditorModelPath } from './editorModels'
import { createInlineCompletionsSource, inlineModelPath, type InlineCompletionsSource } from './inlineCompletionsProvider'

let registeredMonaco: unknown = null
let registration: Monaco.IDisposable | null = null
let source: InlineCompletionsSource | null = null

export function ensureInlineCompletionsProvider(monaco: typeof Monaco): void {
  if (registeredMonaco === monaco) return
  registration?.dispose?.()
  source?.cancelActive()
  const current = createInlineCompletionsSource({
    getSettings: () => useStore.getState().settings,
    getPath: (model) => getEditorModelPath(model) || inlineModelPath(model),
    complete: (request) => window.api.aiInlineComplete(request),
    cancel: (requestId) => { void window.api.aiInlineCancel?.(requestId) },
  })
  source = current
  registeredMonaco = monaco
  registration = monaco.languages?.registerInlineCompletionsProvider?.('*', {
    provideInlineCompletions: (model, position, context, token) => current.provideInlineCompletions(model, position, context, token),
    freeInlineCompletions: () => {},
  }) ?? null
}

export function resetInlineCompletionsProviderForTests(): void {
  source?.cancelActive()
  registration?.dispose?.()
  source = null
  registration = null
  registeredMonaco = null
}
