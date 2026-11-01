export type AttachedImage = { data: string; name: string }
export type ComputerScreenshotResult = { text: string; imageData?: string }

export const MAX_SCREENSHOT_LONG_SIDE = 1280
export const MAX_SCREENSHOT_BYTES = 1_500_000
export const SCREENSHOT_RETENTION_MS = 24 * 60 * 60 * 1000

export function shouldDeleteScreenshot(mtimeMs: number, now = Date.now()): boolean {
  return Number.isFinite(mtimeMs) && now - mtimeMs > SCREENSHOT_RETENTION_MS
}

const MAX_IMAGES = 4
const MAX_TOTAL_BYTES = 10 * 1024 * 1024
const IMAGE_DATA = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/i

export function sanitizeComputerScreenshotResult(raw: string): ComputerScreenshotResult {
  try {
    const parsed = JSON.parse(raw) as { imageData?: unknown; imagePath?: unknown; width?: unknown; height?: unknown }
    const imageData = typeof parsed.imageData === 'string' && parsed.imageData.startsWith('data:image/') ? parsed.imageData : undefined
    const metadata = [
      typeof parsed.imagePath === 'string' ? `path=${parsed.imagePath}` : '',
      typeof parsed.width === 'number' ? `width=${parsed.width}` : '',
      typeof parsed.height === 'number' ? `height=${parsed.height}` : '',
    ].filter(Boolean)
    return { text: `Computer screenshot captured (image attached${metadata.length ? `; ${metadata.join(', ')}` : ''}).`, ...(imageData ? { imageData } : {}) }
  } catch {
    return { text: 'Computer screenshot captured (image attached).' }
  }
}

export function imageAttachmentError(images: AttachedImage[]): string | null {
  if (images.length > MAX_IMAGES) return `Attach no more than ${MAX_IMAGES} images per request.`
  let bytes = 0
  for (const image of images) {
    const match = image.data.match(IMAGE_DATA)
    if (!match) return 'Only PNG, JPEG, WebP, and GIF images can be sent to the model.'
    bytes += Math.floor(match[2].length * 3 / 4) - (match[2].endsWith('==') ? 2 : match[2].endsWith('=') ? 1 : 0)
  }
  return bytes > MAX_TOTAL_BYTES ? 'Attached images exceed the 10 MB per-request limit.' : null
}

export function withImageContent(messages: { role: string; content: string }[], images: AttachedImage[]) {
  if (images.length === 0) return messages
  let index = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') { index = i; break }
  }
  if (index < 0) return messages
  return messages.map((message, i) => i === index ? {
    ...message,
    content: [
      { type: 'text', text: message.content },
      ...images.map((image) => ({ type: 'image_url', image_url: { url: image.data } })),
    ],
  } : message)
}

export function fitImageSize(width: number, height: number, maxLongSide = MAX_SCREENSHOT_LONG_SIDE): { width: number; height: number } {
  const safeWidth = Math.max(1, Math.round(width))
  const safeHeight = Math.max(1, Math.round(height))
  const scale = Math.min(1, maxLongSide / Math.max(safeWidth, safeHeight))
  return { width: Math.max(1, Math.round(safeWidth * scale)), height: Math.max(1, Math.round(safeHeight * scale)) }
}

export function providerSupportsVision(provider: { id?: string; model?: string; supportsVision?: boolean }): boolean {
  if (typeof provider.supportsVision === 'boolean') return provider.supportsVision
  const value = `${provider.id || ''} ${provider.model || ''}`.toLowerCase()
  return /gemini|openai|anthropic|claude|gpt-4o|gpt-4\.1|mistral-large|pixtral|qwen2\.5-vl|llava|vision/.test(value)
}

export function withVisionImage(messages: { role: string; content: any }[], image: AttachedImage, supportsVision: boolean) {
  if (supportsVision) return withImageContent(messages as { role: string; content: string }[], [image])
  const note = `[Desktop screenshot captured as ${image.name}; this provider does not support image input. Tell the user to switch to a vision-capable provider to inspect it.]`
  let index = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') { index = i; break }
  }
  return index < 0 ? messages : messages.map((message, i) => i === index ? { ...message, content: `${typeof message.content === 'string' ? message.content : ''}\n\n${note}` } : message)
}

export function toAnthropicContent(content: string | unknown[]): string | unknown[] {
  if (!Array.isArray(content)) return content
  return content.map((part: any) => {
    if (part?.type !== 'image_url') return part
    const match = String(part.image_url?.url || '').match(IMAGE_DATA)
    if (!match) return part
    return { type: 'image', source: { type: 'base64', media_type: match[1].toLowerCase(), data: match[2] } }
  })
}
