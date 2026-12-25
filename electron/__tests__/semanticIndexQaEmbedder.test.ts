// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const localModelsMock = vi.hoisted(() => ({
  calls: 0,
  modelId: 'real-local-embed',
}))

vi.mock('../localModels', () => ({
  acquireSemanticEmbedding: async () => {
    localModelsMock.calls += 1
    return {
      modelId: localModelsMock.modelId,
      embedDocument: async () => [1, 0],
      embedQuery: async () => [1, 0],
    }
  },
}))

import {
  SEMANTIC_QA_EMBEDDER_ENV,
  rebuildSemanticIndex,
  resetSemanticIndexStateForTests,
  semanticIndexStoreDir,
  shouldUseQaHashEmbedder,
} from '../semanticIndex'

let root: string
let userData: string
const originalQaEmbedder = process.env[SEMANTIC_QA_EMBEDDER_ENV]

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-semantic-qa-'))
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-semantic-qa-userdata-'))
  fs.writeFileSync(path.join(root, 'search.ts'), 'export function binarySearch() { return 1 }\n')
  process.env[SEMANTIC_QA_EMBEDDER_ENV] = 'hash'
  localModelsMock.calls = 0
})

afterEach(() => {
  resetSemanticIndexStateForTests()
  if (originalQaEmbedder === undefined) delete process.env[SEMANTIC_QA_EMBEDDER_ENV]
  else process.env[SEMANTIC_QA_EMBEDDER_ENV] = originalQaEmbedder
  for (const dir of [root, userData]) fs.rmSync(dir, { recursive: true, force: true })
})

describe('semantic index QA embedder gate', () => {
  it('uses the QA hash embedder in an unpacked build when the env var is set', async () => {
    const status = await rebuildSemanticIndex(root, { userDataDir: userData, yieldBetweenFiles: false, isPackaged: false })
    expect(status.state).toBe('ready')
    expect(status.modelId).toBe('qa-hash-embedder')
    expect(localModelsMock.calls).toBe(0)
    const dir = semanticIndexStoreDir(userData, root)
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { modelId: string }
    expect(manifest.modelId).toBe('qa-hash-embedder')
  })

  it('ignores the QA hash embedder in a packaged build and uses the real local model', async () => {
    const status = await rebuildSemanticIndex(root, { userDataDir: userData, yieldBetweenFiles: false, isPackaged: true })
    expect(status.state).toBe('ready')
    expect(status.modelId).toBe(localModelsMock.modelId)
    expect(localModelsMock.calls).toBe(1)
    const dir = semanticIndexStoreDir(userData, root)
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { modelId: string }
    expect(manifest.modelId).toBe(localModelsMock.modelId)
  })

  it('allows the QA hash embedder without a flag only under NODE_ENV=test', () => {
    expect(shouldUseQaHashEmbedder(true)).toBe(false)
    expect(shouldUseQaHashEmbedder(false)).toBe(true)
    expect(shouldUseQaHashEmbedder(undefined)).toBe(process.env.NODE_ENV === 'test')
  })
})
