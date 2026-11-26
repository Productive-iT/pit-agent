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
          altVersion: 1,
          getValue: () => model.value,
          setValue: (next: string) => {
            model.value = next
            model.altVersion += 1
          },
          getAlternativeVersionId: () => model.altVersion,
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

describe('store + Monaco alt version undo-to-clean', () => {
  beforeEach(async () => {
    disposeAllEditorModels()
    setMonacoApi(fakeMonaco() as never)
    const { useStore } = await import('../store')
    useStore.setState({
      openFiles: [],
      openTabs: {},
      selectedFile: null,
      fileContent: '',
      fileDirty: false,
      dirtyFiles: [],
    })
  })

  it('type then undo to saved alt version is clean (no close prompt)', async () => {
    const { useStore } = await import('../store')
    const { isTabDirty } = await import('./editorTabs')
    useStore.getState().ensureOpenTab('C:/a.ts', 'const a = 1')
    useStore.getState().setSelectedFile('C:/a.ts')
    const model = ensureEditorModel('C:/a.ts', 'const a = 1', 'typescript') as unknown as {
      getAlternativeVersionId: () => number
      setValue: (value: string) => void
      altVersion: number
      value: string
    }
    const savedAlt = model.getAlternativeVersionId()
    useStore.getState().setTabSavedAltVersion('C:/a.ts', savedAlt)

    useStore.getState().applyTabEdit('C:/a.ts', 'const a = 2')
    model.setValue('const a = 2')
    expect(isTabDirty(useStore.getState().openTabs['C:/a.ts'], model.getAlternativeVersionId())).toBe(true)
    expect(useStore.getState().getDirtyFiles().length).toBe(1)

    // Undo restores prior alt id, then buffer — dirty clears, so no close prompt.
    model.altVersion = savedAlt
    model.value = 'const a = 1'
    useStore.getState().applyTabEdit('C:/a.ts', 'const a = 1')
    expect(isTabDirty(useStore.getState().openTabs['C:/a.ts'], model.getAlternativeVersionId())).toBe(false)
    expect(useStore.getState().getDirtyFiles()).toEqual([])
    expect(useStore.getState().fileDirty).toBe(false)
  })
})
