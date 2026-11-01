import { describe, expect, it } from 'vitest'
import { buildHuggingFaceFileUrl, estimateMemoryNeed, fitBadge, isAllowedHuggingFaceUrl, isGguf, recommendModels, sanitizeModelFileName } from './localModels'

describe('built-in local model guidance', () => {
  it('validates GGUF magic', () => { expect(isGguf(new Uint8Array([0x47, 0x47, 0x55, 0x46]))).toBe(true); expect(isGguf(new Uint8Array([0, 1, 2, 3]))).toBe(false) })
  it('uses recommended/possible/heavy thresholds', () => {
    const hw = { totalRamBytes: 16e9, freeRamBytes: 8e9 }
    expect(fitBadge(3e9, hw)).toBe('recommended')
    expect(fitBadge(5e9, hw)).toBe('possible')
    expect(fitBadge(8.1e9, hw)).toBe('too-heavy')
    expect(fitBadge(16.1e9, hw)).toBe('too-heavy')
  })
  it('includes model plus KV cache and overhead', () => { expect(estimateMemoryNeed(1e9, 4096)).toBeGreaterThan(1e9) })
  it('filters recommendations by hardware fit', () => { expect(recommendModels({ totalRamBytes: 4e9, freeRamBytes: 4e9, cpuCores: 4, freeDiskBytes: 1e12 }).every((model) => model.fit !== 'too-heavy')).toBe(true) })
  it('allows only HTTPS Hugging Face hosts', () => { expect(isAllowedHuggingFaceUrl('https://huggingface.co/Qwen/model')).toBe(true); expect(isAllowedHuggingFaceUrl('https://cdn-lfs.hf.co/model')).toBe(true); expect(isAllowedHuggingFaceUrl('https://evil.example/model')).toBe(false); expect(isAllowedHuggingFaceUrl('http://huggingface.co/model')).toBe(false) })
  it('rejects non-GGUF model names and strips path traversal', () => { expect(sanitizeModelFileName('nested/model.gguf')).toBe('model.gguf'); expect(sanitizeModelFileName('../model.gguf')).toBe('model.gguf'); expect(() => sanitizeModelFileName('model.bin')).toThrow() })
  it('encodes repository and subfolder URL segments independently', () => { expect(buildHuggingFaceFileUrl('owner/repo', 'sub folder/model q4.gguf')).toBe('https://huggingface.co/owner/repo/resolve/main/sub%20folder/model%20q4.gguf') })
  it.each([
    ['4 GB', 4e9, 2e9, 0.9e9, 'recommended'],
    ['8 GB', 8e9, 4e9, 2.1e9, 'possible'],
    ['16 GB', 16e9, 8e9, 6.4e9, 'possible'],
    ['32 GB', 32e9, 16e9, 12e9, 'possible'],
  ])('fits hardware profile %s conservatively', (_label, total, free, need, expected) => { expect(fitBadge(need as number, { totalRamBytes: total as number, freeRamBytes: free as number })).toBe(expected) })
  it.each(['model.gguf.bak', '.gguf', 'model', 'model.gguf/child', 'model name.gguf', 'model;evil.gguf', 'model%2Fevil.gguf', 'model.gguf.tmp'])('rejects unsafe model filename %s', (name) => { expect(() => sanitizeModelFileName(name)).toThrow() })
  it.each(['https://cdn-lfs.huggingface.co/file', 'https://x.huggingface.co/api', 'https://hf.co/repo'])('accepts supported Hugging Face host %s', (url) => { expect(isAllowedHuggingFaceUrl(url)).toBe(true) })
})
