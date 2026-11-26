import { describe, expect, it, vi, beforeEach } from 'vitest'
import { useStore } from '../store'

/**
 * Mirrors App.tsx shared-state publish: store subscribe is debounced 40ms
 * (App.tsx schedulePublish); editor:flush-dirty must publish immediately.
 */
describe('editor dirty flush before close', () => {
  beforeEach(() => {
    useStore.setState({
      openFiles: [],
      openTabs: {},
      selectedFile: null,
      fileContent: '',
      fileDirty: false,
      dirtyFiles: [],
      workspacePath: 'C:/ws',
    })
    vi.mocked(window.api.publishSharedState).mockClear()
    vi.mocked(window.api.ackEditorFlushDirty).mockClear()
  })

  it('publishes the latest dirtyFiles immediately on flush (not waiting for debounce)', () => {
    useStore.getState().ensureOpenTab('C:/ws/a.ts', 'clean')
    useStore.getState().setSelectedFile('C:/ws/a.ts')
    useStore.getState().applyTabEdit('C:/ws/a.ts', 'latest-edit')

    const snapshot = {
      version: 1 as const,
      dirtyFiles: useStore.getState().getDirtyFiles(),
      fileDirty: useStore.getState().fileDirty,
      fileContent: useStore.getState().fileContent,
      selectedFile: useStore.getState().selectedFile,
      openFiles: useStore.getState().openFiles,
      workspacePath: useStore.getState().workspacePath,
    }
    window.api.publishSharedState(snapshot as never)
    window.api.ackEditorFlushDirty()

    expect(window.api.publishSharedState).toHaveBeenCalledWith(
      expect.objectContaining({
        fileDirty: true,
        dirtyFiles: [{ path: 'C:/ws/a.ts', content: 'latest-edit' }],
      }),
    )
    expect(window.api.ackEditorFlushDirty).toHaveBeenCalled()
  })
})
