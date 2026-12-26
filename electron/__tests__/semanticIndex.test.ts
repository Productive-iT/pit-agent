// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  chunkSourceText,
  clearSemanticIndex,
  createHashEmbedder,
  isSemanticIndexExcluded,
  querySemanticIndex,
  queueSemanticIndexUpdate,
  rebuildSemanticIndex,
  resetSemanticIndexStateForTests,
  semanticIndexStoreDir,
  setSemanticIndexEmbedderProviderForTests,
  updateSemanticIndexFiles,
  type SemanticIndexEmbedder,
  type SemanticIndexManifest,
  type SemanticIndexStatus,
} from '../semanticIndex'
import { createSemanticIndexApi, searchRepoWithSemantic } from '../semanticIndexApi'
import { stopRepoIndexWatchers } from '../repoIndex'

let root: string
let userData: string
let outsideDir: string

function makeEmbedder(calls?: string[], modelId = 'mock-embed'): SemanticIndexEmbedder {
  const hash = createHashEmbedder(64)
  return {
    modelId,
    dimension: 64,
    embedDocument: async (text: string) => { calls?.push(text); return hash.embedDocument(text) },
    embedQuery: async (text: string) => hash.embedQuery(text),
  }
}

function readManifest(): SemanticIndexManifest {
  return JSON.parse(fs.readFileSync(path.join(semanticIndexStoreDir(userData, root), 'manifest.json'), 'utf8')) as SemanticIndexManifest
}

function listTree(dir: string, base = dir): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    out.push(path.relative(base, full).replace(/\\/g, '/'))
    if (entry.isDirectory()) out.push(...listTree(full, base))
  }
  return out.sort()
}

const options = () => ({ userDataDir: userData, embedder: makeEmbedder(), yieldBetweenFiles: false })

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-semantic-index-'))
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-semantic-userdata-'))
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-semantic-outside-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true })
  fs.mkdirSync(path.join(root, 'build'), { recursive: true })
  fs.mkdirSync(path.join(root, '.ssh'), { recursive: true })
  fs.mkdirSync(path.join(root, '.aws'), { recursive: true })
  fs.mkdirSync(path.join(root, 'secrets'), { recursive: true })
  fs.writeFileSync(path.join(root, '.gitignore'), 'ignored.txt\n')
  fs.writeFileSync(path.join(root, 'ignored.txt'), 'binary search algorithm ignored by gitignore\n')
  fs.writeFileSync(path.join(root, 'src', 'search.ts'), [
    'export function binarySearch(sorted: number[], target: number): number {',
    '  let low = 0',
    '  let high = sorted.length - 1',
    '  while (low <= high) {',
    '    const mid = Math.floor((low + high) / 2)',
    '    if (sorted[mid] === target) return mid',
    '    if (sorted[mid] < target) low = mid + 1',
    '    else high = mid - 1',
    '  }',
    '  return -1',
    '}',
    '',
  ].join('\n'))
  fs.writeFileSync(path.join(root, 'src', 'math.ts'), 'export function addNumbers(a: number, b: number) { return a + b }\n')
  fs.writeFileSync(path.join(root, 'README.md'), '# Demo project\n\nNotes for the fixture workspace.\n')
  fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'binary search inside node_modules\n')
  fs.writeFileSync(path.join(root, 'dist', 'out.js'), 'binary search inside dist\n')
  fs.writeFileSync(path.join(root, 'build', 'out.js'), 'binary search inside build\n')
  fs.writeFileSync(path.join(root, '.env'), 'SECRET_TOKEN=must_never_index\n')
  fs.writeFileSync(path.join(root, '.env.local'), 'LOCAL_SECRET=must_never_index\n')
  fs.writeFileSync(path.join(root, '.ssh', 'config'), 'Host demo\n')
  fs.writeFileSync(path.join(root, '.aws', 'credentials'), 'aws_secret_access_key = demo\n')
  fs.writeFileSync(path.join(root, 'secrets', 'notes.md'), 'secret notes\n')
  fs.writeFileSync(path.join(root, 'server.key'), 'PRIVATE KEY\n')
  fs.writeFileSync(path.join(root, 'cert.pem'), 'CERTIFICATE\n')
  fs.writeFileSync(path.join(root, 'id_rsa'), 'PRIVATE KEY\n')
  fs.writeFileSync(path.join(root, 'password.txt'), 'password=demo\n')
  fs.writeFileSync(path.join(root, 'credentials.json'), '{"token":"demo"}\n')
  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ name: 'demo', lockfileVersion: 3 }) + '\n')
  fs.writeFileSync(path.join(root, 'big.ts'), 'binary search ' + 'x'.repeat(600 * 1024) + '\n')
  fs.writeFileSync(path.join(root, 'binary.ts'), Buffer.from([0x62, 0x00, 0x69, 0x6e]))
  fs.writeFileSync(path.join(outsideDir, 'outside.ts'), 'export const outsideSecret = "binary search algorithm"\n')
})

afterEach(() => {
  stopRepoIndexWatchers()
  resetSemanticIndexStateForTests()
  for (const dir of [root, userData, outsideDir]) fs.rmSync(dir, { recursive: true, force: true })
})

describe('semanticIndex core', () => {
  it('splits source into ~60-line chunks with a 10-line overlap', () => {
    const lines = Array.from({ length: 130 }, (_, index) => `line ${index + 1}`)
    const chunks = chunkSourceText(lines.join('\n'))
    expect(chunks.map((chunk) => [chunk.startLine, chunk.endLine])).toEqual([[1, 60], [51, 110], [101, 130]])
    expect(chunks[1].text.split('\n')).toHaveLength(60)
    expect(chunks[1].text.startsWith('line 51')).toBe(true)
    expect(chunkSourceText('   \n\n')).toEqual([])
  })

  it('applies the #86 exclusions, gitignore, skip dirs, lockfiles, and 512 KB cap', async () => {
    for (const sample of ['C:/repo/.env', 'C:/repo/.env.production', 'C:/repo/server.key', 'C:/repo/cert.pem', 'C:/repo/.ssh/config', 'C:/repo/.aws/credentials', 'C:/repo/api-secret.json', 'C:/repo/credentials.json', 'C:/repo/tls.crt']) {
      expect(isSemanticIndexExcluded(sample)).toBe(true)
    }
    expect(isSemanticIndexExcluded('src/search.ts')).toBe(false)

    const status = await rebuildSemanticIndex(root, options())
    expect(status.state).toBe('ready')
    const manifest = readManifest()
    expect(Object.keys(manifest.files).sort()).toEqual(['README.md', 'src/math.ts', 'src/search.ts'])
    const raw = fs.readFileSync(path.join(semanticIndexStoreDir(userData, root), 'manifest.json'), 'utf8')
    expect(raw).not.toContain('.env')
    expect(raw).not.toContain('SECRET_TOKEN')
    expect(raw).not.toContain('package-lock')
    expect(raw).not.toContain('node_modules')
    expect(raw).not.toContain('ignored.txt')
    expect(raw).not.toContain('outside.ts')
  })

  it('stores data under userData and never inside the workspace', async () => {
    const before = listTree(root)
    const status = await rebuildSemanticIndex(root, options())
    expect(status.state).toBe('ready')
    const dir = semanticIndexStoreDir(userData, root)
    expect(dir.startsWith(path.join(userData, 'semantic-index'))).toBe(true)
    expect(path.basename(dir)).toMatch(/^[a-f0-9]{64}$/)
    expect(fs.existsSync(path.join(dir, 'manifest.json'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'vectors'))).toBe(true)
    expect(listTree(root)).toEqual(before)
    expect(listTree(userData).some((entry) => entry.includes('semantic-index'))).toBe(true)
  })

  it('never indexes paths outside the workspace root', async () => {
    const calls: string[] = []
    const opts = { userDataDir: userData, embedder: makeEmbedder(calls), yieldBetweenFiles: false }
    await rebuildSemanticIndex(root, opts)
    const manifestBefore = readManifest()
    const outsideFile = path.join(outsideDir, 'outside.ts')
    const status = await updateSemanticIndexFiles(root, [outsideFile, '../outside.ts'], opts)
    const manifestAfter = readManifest()
    expect(Object.keys(manifestAfter.files)).toEqual(Object.keys(manifestBefore.files))
    expect(manifestAfter.files['outside.ts']).toBeUndefined()
    expect(JSON.stringify(manifestAfter)).not.toContain('outsideSecret')
    expect(calls.some((text) => text.includes('outsideSecret'))).toBe(false)
    expect(status.state).toBe('ready')
  })

  it('returns cosine top-k hits with path, lines, snippet, and score', async () => {
    await rebuildSemanticIndex(root, options())
    const result = await querySemanticIndex(root, 'binary search sorted array target', 8, options())
    expect('error' in result).toBe(false)
    if ('error' in result) return
    expect(result.hits.length).toBeGreaterThan(0)
    expect(result.hits[0]).toMatchObject({ path: 'src/search.ts', startLine: 1, endLine: 12, lines: '1-12' })
    expect(result.hits[0].snippet).toContain('binarySearch')
    expect(result.hits[0].score).toBeGreaterThan(0)
    const limited = await querySemanticIndex(root, 'numbers', 1, options())
    if (!('error' in limited)) expect(limited.hits).toHaveLength(1)
  })

  it('stops adding files at the size cap and reports cap reached', async () => {
    for (const name of ['src/math.ts', 'README.md', 'src/search.ts']) fs.rmSync(path.join(root, name))
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const alpha = 1\n')
    fs.writeFileSync(path.join(root, 'src', 'b.ts'), 'export const beta = 2\n')
    fs.writeFileSync(path.join(root, 'src', 'c.ts'), 'export const gamma = 3\n')
    const capped = await rebuildSemanticIndex(root, { userDataDir: userData, embedder: makeEmbedder(), maxBytes: 700, yieldBetweenFiles: false })
    expect(capped.state).toBe('cap-reached')
    expect(capped.capReached).toBe(true)
    expect(capped.message).toBe('cap reached')
    const manifest = readManifest()
    const indexed = Object.keys(manifest.files)
    expect(indexed.length).toBeGreaterThanOrEqual(1)
    expect(indexed.length).toBeLessThan(3)
    expect(manifest.capReached).toBe(true)
    const result = await querySemanticIndex(root, 'alpha', 8, { userDataDir: userData, embedder: makeEmbedder(), maxBytes: 700, yieldBetweenFiles: false })
    expect('error' in result).toBe(false)
    if (!('error' in result)) expect(result.hits.some((hit) => hit.path === indexed[0])).toBe(true)
    const rebuilt = await rebuildSemanticIndex(root, { userDataDir: userData, embedder: makeEmbedder(), maxBytes: 1024 * 1024, yieldBetweenFiles: false, force: true })
    expect(rebuilt.state).toBe('ready')
    expect(rebuilt.capReached).toBe(false)
    expect(Object.keys(readManifest().files).sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts'])
  })

  it('Clear deletes the workspace index folder', async () => {
    await rebuildSemanticIndex(root, options())
    const dir = semanticIndexStoreDir(userData, root)
    expect(fs.existsSync(dir)).toBe(true)
    const status = await clearSemanticIndex(root, options())
    expect(status.state).toBe('idle')
    expect(status.files).toBe(0)
    expect(fs.existsSync(dir)).toBe(false)
    expect(fs.existsSync(path.join(userData, 'semantic-index'))).toBe(true)
  })

  it('re-embeds only changed files and removes deleted file chunks', async () => {
    const calls: string[] = []
    const opts = () => ({ userDataDir: userData, embedder: makeEmbedder(calls), yieldBetweenFiles: false })
    await rebuildSemanticIndex(root, opts())
    const before = readManifest()
    const vectorsDir = path.join(semanticIndexStoreDir(userData, root), 'vectors')
    const searchVectorBefore = fs.readFileSync(path.join(vectorsDir, before.files['src/search.ts'].vectorFile))
    const mathVectorBefore = fs.readFileSync(path.join(vectorsDir, before.files['src/math.ts'].vectorFile))
    const searchMtime = fs.statSync(path.join(root, 'src', 'search.ts')).mtimeMs
    const searchHashBefore = before.files['src/search.ts'].hash
    calls.length = 0

    fs.writeFileSync(path.join(root, 'src', 'math.ts'), 'export function multiplyNumbers(a: number, b: number) { return a * b }\n')
    const future = new Date(Date.now() + 2000)
    fs.utimesSync(path.join(root, 'src', 'math.ts'), future, future)
    const updated = await updateSemanticIndexFiles(root, ['src/math.ts'], opts())
    expect(updated.state).toBe('ready')
    expect(updated.updatedFiles).toBe(1)
    expect(updated.removedFiles).toBe(0)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('multiplyNumbers')
    const after = readManifest()
    expect(after.files['src/math.ts'].hash).not.toBe(before.files['src/math.ts'].hash)
    expect(after.files['src/search.ts'].hash).toBe(searchHashBefore)
    expect(fs.statSync(path.join(root, 'src', 'search.ts')).mtimeMs).toBe(searchMtime)
    expect(fs.readFileSync(path.join(vectorsDir, after.files['src/search.ts'].vectorFile)).equals(searchVectorBefore)).toBe(true)
    expect(fs.readFileSync(path.join(vectorsDir, after.files['src/math.ts'].vectorFile)).equals(mathVectorBefore)).toBe(false)
    expect(fs.readFileSync(path.join(vectorsDir, after.files['src/math.ts'].vectorFile)).byteLength).toBe(after.files['src/math.ts'].vectorBytes)

    // Same content again does not re-embed.
    calls.length = 0
    const noop = await updateSemanticIndexFiles(root, ['src/math.ts'], opts())
    expect(noop.updatedFiles).toBe(0)
    expect(calls).toHaveLength(0)

    // Deleted file chunks are removed.
    fs.rmSync(path.join(root, 'src', 'math.ts'))
    const removed = await updateSemanticIndexFiles(root, ['src/math.ts'], opts())
    expect(removed.removedFiles).toBe(1)
    const finalManifest = readManifest()
    expect(finalManifest.files['src/math.ts']).toBeUndefined()
    expect(fs.existsSync(path.join(vectorsDir, before.files['src/math.ts'].vectorFile))).toBe(false)
    expect(finalManifest.files['src/search.ts']).toBeDefined()
  })

  it('debounces incremental watcher updates', async () => {
    const calls: string[] = []
    const opts = { userDataDir: userData, embedder: makeEmbedder(calls), debounceMs: 40, yieldBetweenFiles: false }
    await rebuildSemanticIndex(root, opts)
    calls.length = 0
    fs.writeFileSync(path.join(root, 'README.md'), '# Demo project\n\nUpdated notes for the debounce check.\n')
    const future = new Date(Date.now() + 2000)
    fs.utimesSync(path.join(root, 'README.md'), future, future)
    queueSemanticIndexUpdate(root, ['README.md'], opts)
    const deadline = Date.now() + 4000
    let updated: boolean
    while (Date.now() < deadline) {
      const manifest = readManifest()
      if (calls.length > 0 && manifest.files['README.md']?.hash !== undefined) { updated = calls.some((text) => text.includes('Updated notes')) || manifest.files['README.md']?.size !== undefined; if (updated) break }
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    expect(calls.length).toBe(1)
    expect(calls[0]).toContain('Updated notes')
  })
})

describe('semanticIndex API', () => {
  it('refuses all work when disabled (no IPC side effects, nothing written)', async () => {
    const calls: string[] = []
    setSemanticIndexEmbedderProviderForTests(async () => makeEmbedder(calls))
    let enabled = false
    const api = createSemanticIndexApi({
      userDataDir: userData,
      getWorkspacePath: () => root,
      loadSettings: async () => ({ semanticIndexEnabled: enabled, semanticIndexMaxMb: 200 }),
    })
    const status = await api.status()
    expect(status.state).toBe('off')
    const rebuild = await api.rebuild()
    expect(rebuild.ok).toBe(false)
    if (!rebuild.ok) expect(rebuild.error).toContain('disabled')
    const query = await api.query('binary search')
    expect(query.ok).toBe(false)
    if (!query.ok) expect(query.error).toContain('disabled')
    await api.applySettings()
    expect(calls).toHaveLength(0)
    expect(fs.existsSync(path.join(userData, 'semantic-index'))).toBe(false)
    expect(listTree(userData)).toEqual([])

    enabled = true
    const idle = await api.status()
    expect(idle.state).toBe('idle')
    const built = await api.rebuild()
    expect(built.ok).toBe(true)
    if (built.ok) expect(built.status.state).toBe('ready')
    const results = await api.query('binary search sorted array')
    expect(results.ok).toBe(true)
    if (results.ok) expect(results.hits[0]?.path).toBe('src/search.ts')
    const cleared = await api.clear()
    expect(cleared.ok).toBe(true)
    if (cleared.ok) expect(cleared.status.state).toBe('idle')
    expect(fs.existsSync(semanticIndexStoreDir(userData, root))).toBe(false)
  })

  it('Clear works when the index is disabled and deletes existing data', async () => {
    setSemanticIndexEmbedderProviderForTests(async () => makeEmbedder())
    let enabled = true
    const api = createSemanticIndexApi({
      userDataDir: userData,
      getWorkspacePath: () => root,
      loadSettings: async () => ({ semanticIndexEnabled: enabled, semanticIndexMaxMb: 200 }),
    })
    const built = await api.rebuild()
    expect(built.ok).toBe(true)
    const dir = semanticIndexStoreDir(userData, root)
    expect(fs.existsSync(dir)).toBe(true)
    enabled = false
    expect((await api.status()).state).toBe('off')
    const cleared = await api.clear()
    expect(cleared.ok).toBe(true)
    if (cleared.ok) expect(cleared.status.state).toBe('idle')
    expect(fs.existsSync(dir)).toBe(false)
  })

  it('Clear still requires an open workspace', async () => {
    const api = createSemanticIndexApi({
      userDataDir: userData,
      getWorkspacePath: () => '',
      loadSettings: async () => ({ semanticIndexEnabled: false, semanticIndexMaxMb: 200 }),
    })
    const cleared = await api.clear()
    expect(cleared.ok).toBe(false)
    if (!cleared.ok) expect(cleared.error).toContain('workspace')
  })

  it('reports a clear error and falls back to keyword search when the model is missing', async () => {
    setSemanticIndexEmbedderProviderForTests(async () => {
      throw new Error('No local embedding model is installed. Download a small embedding GGUF in Settings → Models → Local models. Keyword search stays active.')
    })
    const api = createSemanticIndexApi({
      userDataDir: userData,
      getWorkspacePath: () => root,
      loadSettings: async () => ({ semanticIndexEnabled: true, semanticIndexMaxMb: 200 }),
    })
    const statuses: SemanticIndexStatus[] = []
    const rebuild = await api.rebuild()
    expect(rebuild.ok).toBe(true)
    if (rebuild.ok) statuses.push(rebuild.status)
    expect(statuses[0].state).toBe('error')
    expect(statuses[0].error).toContain('No local embedding model')
    const query = await api.query('binary search')
    expect(query.ok).toBe(false)
    if (!query.ok) expect(query.error).toContain('No local embedding model')

    const fallback = await searchRepoWithSemantic({
      root,
      query: 'binary search',
      limit: 10,
      settings: { semanticIndexEnabled: true, semanticIndexMaxMb: 200 },
      userDataDir: userData,
    })
    expect(fallback.mode).toBe('keyword')
    expect(fallback.fallbackReason).toContain('No local embedding model')
    expect(fallback.result).toContain('src/search.ts')

    const keyword = await searchRepoWithSemantic({
      root,
      query: 'binary search',
      limit: 10,
      settings: { semanticIndexEnabled: false },
      userDataDir: userData,
    })
    expect(keyword.mode).toBe('keyword')
    expect(keyword.fallbackReason).toBeUndefined()
    expect(keyword.result).not.toContain('semantic index')
  })

  it('uses semantic results for repo_search when enabled and ready', async () => {
    setSemanticIndexEmbedderProviderForTests(async () => makeEmbedder())
    const semantic = await searchRepoWithSemantic({
      root,
      query: 'binary search sorted array target',
      limit: 10,
      settings: { semanticIndexEnabled: true, semanticIndexMaxMb: 200 },
      userDataDir: userData,
    })
    expect(semantic.mode).toBe('semantic')
    expect(semantic.result).toContain('semantic index')
    expect(semantic.result).toContain('src/search.ts')
    expect(semantic.result).toContain('reason=semantic')
    expect(fs.existsSync(semanticIndexStoreDir(userData, root))).toBe(true)
  })

  it('applies settings and builds the index in the background when enabled', async () => {
    let enabled = false
    setSemanticIndexEmbedderProviderForTests(async () => makeEmbedder())
    const api = createSemanticIndexApi({
      userDataDir: userData,
      getWorkspacePath: () => root,
      loadSettings: async () => ({ semanticIndexEnabled: enabled, semanticIndexMaxMb: 200 }),
    })
    await api.applySettings()
    expect(fs.existsSync(path.join(userData, 'semantic-index'))).toBe(false)
    enabled = true
    await api.applySettings()
    const deadline = Date.now() + 5000
    let state = ''
    while (Date.now() < deadline) {
      state = (await api.status()).state
      if (state === 'ready') break
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    expect(state).toBe('ready')
    enabled = false
    await api.applySettings()
    expect((await api.status()).state).toBe('off')
    expect(fs.existsSync(semanticIndexStoreDir(userData, root))).toBe(true)
  })

  it('derives a stable store folder name from the workspace root', () => {
    const dir = semanticIndexStoreDir(userData, root)
    const expected = crypto.createHash('sha256').update(path.resolve(root).replace(/\\/g, '/')).digest('hex')
    if (process.platform !== 'win32') expect(path.basename(dir)).toBe(expected)
    expect(semanticIndexStoreDir(userData, root)).toBe(dir)
  })
})
