import { describe, expect, it } from 'vitest'
import { formatHuggingFaceListError } from './ModelsNativePage'

describe('Hugging Face model listing errors', () => {
  it('explains that a 401/404 may be a missing or gated model file', () => {
    expect(formatHuggingFaceListError(new Error('Hugging Face returned 401.'))).toContain('file not found or gated')
    expect(formatHuggingFaceListError(new Error('Hugging Face returned 404.'))).toContain('file not found or gated')
  })
})
