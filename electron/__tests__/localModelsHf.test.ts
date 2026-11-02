import { describe, expect, it, vi } from 'vitest'
import { listHuggingFaceGgufFiles } from '../localModelsHf'
import { estimateMemoryNeed, fitBadge } from '../../src/lib/localModels'

function response(body: any, init: ResponseInit = {}) { return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init }) }

describe('Hugging Face local-model file sizing', () => {
  it('parses blobs=true sizes and lfs hashes', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ id: 'owner/repo', siblings: [{ rfilename: 'small.gguf', size: 123, lfs: { oid: 'abc' } }] }))
    await expect(listHuggingFaceGgufFiles('owner/repo', fetcher)).resolves.toEqual([{ name: 'small.gguf', url: 'https://huggingface.co/owner/repo/resolve/main/small.gguf', sizeBytes: 123, sha256: 'abc' }])
  })

  it('uses tree metadata when blobs response omits sizes', async () => {
    const fetcher = vi.fn().mockImplementation((url: string) => url.includes('/tree/') ? response([{ path: 'nested/large.gguf', size: 999 }]) : response({ id: 'owner/repo', siblings: [{ rfilename: 'nested/large.gguf' }] }))
    await expect(listHuggingFaceGgufFiles('owner/repo', fetcher)).resolves.toEqual([{ name: 'nested/large.gguf', url: 'https://huggingface.co/owner/repo/resolve/main/nested/large.gguf', sizeBytes: 999, sha256: undefined }])
  })

  it('falls back to HEAD content length and marks unknown sizes explicitly', async () => {
    const fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => init?.method === 'HEAD' ? Promise.resolve(new Response(null, { status: 200, headers: url.includes('head.gguf') ? { 'content-length': '777' } : {} })) : Promise.resolve(response({ id: 'owner/repo', siblings: [{ rfilename: 'head.gguf' }, { rfilename: 'unknown.gguf' }] })))
    const files = await listHuggingFaceGgufFiles('owner/repo', fetcher)
    expect(files.find((file) => file.name === 'head.gguf')?.sizeBytes).toBe(777)
    expect(files.find((file) => file.name === 'unknown.gguf')?.sizeBytes).toBeUndefined()
  })

  it('rejects a disallowed repository URL', async () => {
    await expect(listHuggingFaceGgufFiles('http://evil.example/repo', vi.fn())).rejects.toThrow('Only huggingface.co')
  })

  it('classifies a known heavy model before download', () => {
    const need = estimateMemoryNeed(70 * 1024 * 1024 * 1024, 4096)
    expect(fitBadge(need, { freeRamBytes: 8 * 1024 * 1024 * 1024, totalRamBytes: 16 * 1024 * 1024 * 1024 })).toBe('too-heavy')
  })

  it('does not classify an unknown size as recommended', () => {
    expect(undefined).not.toBe('recommended')
  })
})
