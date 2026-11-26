import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  disposeAllEditorModels,
  ensureEditorModel,
  getEditorModel,
  setMonacoApi,
} from './editorModels'

function fakeMonaco() {
  const store = new Map<string, { value: string; language: string; disposed: boolean; uri: { path: string } }>()
  return {
    Uri: { parse: (value: string) => ({ path: value }) },
    editor: {
      getModel: (uri: { path: string }) => {
        const found = [...store.values()].find((model) => model.uri.path === uri.path && !model.disposed)
        return found || null
      },
      createModel: (content: string, language: string, uri: { path: string }) => {
        const model = {
          value: content,
          language,
          disposed: false,
          uri,
          getValue: () => model.value,
          setValue: (next: string) => { model.value = next },
          getLanguageId: () => model.language,
          isDisposed: () => model.disposed,
          dispose: () => { model.disposed = true },
        }
        store.set(uri.path, model)
        return model
      },
      setModelLanguage: (model: { language: string }, language: string) => { model.language = language },
    },
  }
}

describe('editorModels registry', () => {
  beforeEach(() => {
    disposeAllEditorModels()
    setMonacoApi(fakeMonaco() as never)
  })

  it('reuses the same model across tab switches so undo history can survive', () => {
    const first = ensureEditorModel('C:/a.ts', 'const a = 1', 'typescript')
    first?.setValue('const a = 2')
    const again = ensureEditorModel('C:/a.ts', 'ignored-disk', 'typescript')
    expect(again).toBe(first)
    expect(again?.getValue()).toBe('const a = 2')
    ensureEditorModel('C:/b.ts', 'const b = 1', 'typescript')
    expect(getEditorModel('C:/a.ts')?.getValue()).toBe('const a = 2')
  })
})
