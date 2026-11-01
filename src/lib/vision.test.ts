import { describe, expect, it } from 'vitest'
import { fitImageSize, imageAttachmentError, providerSupportsVision, sanitizeComputerScreenshotResult, shouldDeleteScreenshot, toAnthropicContent, withImageContent, withVisionImage } from './vision'

const image = { name: 'screen.png', data: 'data:image/png;base64,aGVsbG8=' }

describe('image chat content', () => {
  it('sends image bytes with the newest user request only', () => {
    const messages = [
      { role: 'system', content: 'Guide' },
      { role: 'user', content: 'Earlier request' },
      { role: 'assistant', content: 'Earlier answer' },
      { role: 'user', content: 'What is wrong with this screen?' },
    ]
    const result = withImageContent(messages, [image])
    expect(result[1].content).toBe('Earlier request')
    expect(result[3].content).toEqual([
      { type: 'text', text: 'What is wrong with this screen?' },
      { type: 'image_url', image_url: { url: image.data } },
    ])
    expect(messages[3].content).toBe('What is wrong with this screen?')
  })

  it('converts image content for Anthropic Messages', () => {
    const content = withImageContent([{ role: 'user', content: 'Read this' }], [image])[0].content
    expect(toAnthropicContent(content)).toEqual([
      { type: 'text', text: 'Read this' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
    ])
  })

  it('rejects unsupported or excessive attachments before sending', () => {
    expect(imageAttachmentError([image])).toBeNull()
    expect(imageAttachmentError([{ name: 'a.svg', data: 'data:image/svg+xml;base64,abc=' }])).toMatch(/PNG/)
    expect(imageAttachmentError(Array(5).fill(image))).toMatch(/no more than 4/)
  })
  it('caps screenshot dimensions at 1280px on the long side', () => {
    expect(fitImageSize(2560, 1440)).toEqual({ width: 1280, height: 720 })
    expect(fitImageSize(800, 600)).toEqual({ width: 800, height: 600 })
  })
  it('attaches screenshots for vision providers and explains the fallback for others', () => {
    const messages = [{ role: 'user', content: 'Inspect the desktop.' }]
    expect(withVisionImage(messages, image, true)[0].content).toEqual([
      { type: 'text', text: 'Inspect the desktop.' },
      { type: 'image_url', image_url: { url: image.data } },
    ])
    const fallback = withVisionImage(messages, image, false)[0].content as string
    expect(fallback).toMatch(/does not support image input/)
    expect(fallback).not.toContain('base64,')
  })
  it('detects known vision models conservatively', () => {
    expect(providerSupportsVision({ id: 'gemini', model: 'gemini-2.0-flash' })).toBe(true)
    expect(providerSupportsVision({ id: 'mock-text', model: 'mock-model' })).toBe(false)
    expect(providerSupportsVision({ id: 'mock-text', supportsVision: true })).toBe(true)
  })
  it('expires desktop screenshots after 24 hours', () => {
    const now = 10_000_000
    expect(shouldDeleteScreenshot(now - 24 * 60 * 60 * 1000 - 1, now)).toBe(true)
    expect(shouldDeleteScreenshot(now - 60_000, now)).toBe(false)
  })
  it('strips base64 from the model-facing screenshot result text', () => {
    const result = sanitizeComputerScreenshotResult(JSON.stringify({ imagePath: 'computer-use/desktop.png', width: 1280, height: 720, imageData: 'data:image/png;base64,ZmFrZQ==' }))
    expect(result.text).toContain('image attached')
    expect(result.text).toContain('width=1280')
    expect(result.text).toContain('height=720')
    expect(result.text).toContain('path=computer-use/desktop.png')
    expect(result.text).not.toContain('base64,')
    expect(result.imageData).toContain('base64,')
  })
})
