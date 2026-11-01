import { describe, expect, it } from 'vitest'
import { estimateMemoryNeed, fitBadge, isAllowedHuggingFaceUrl, isGguf, recommendModels } from './localModels'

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
  it('allows only HTTPS Hugging Face hosts', () => { expect(isAllowedHuggingFaceUrl('https://huggingface.co/Qwen/model')).toBe(true); expect(isAllowedHuggingFaceUrl('https://evil.example/model')).toBe(false); expect(isAllowedHuggingFaceUrl('http://huggingface.co/model')).toBe(false) })
})
