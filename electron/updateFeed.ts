export const DEFAULT_UPDATE_FEED_URL = 'https://productiveit.in/downloads/pit-agent/'

export function resolveUpdateFeedUrl(value?: string): string {
  const raw = value?.trim() || DEFAULT_UPDATE_FEED_URL
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Update feed must use http or https')
  return url.toString().replace(/\/?$/, '/')
}

export function parseFeedVersion(text: string): string {
  const match = /^version:\s*['"]?([^'"\s]+)['"]?/m.exec(text)
  const version = match?.[1] || ''
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) throw new Error('Update feed has no valid version')
  return version
}

export async function fetchUpdateMetadata(baseUrl: string, fileName: string, fetcher: typeof fetch = fetch): Promise<{ version: string; source: string }> {
  if (!/^latest(?:-mac|-linux)?\.yml$/.test(fileName)) throw new Error('Unsupported update metadata file')
  const source = new URL(fileName, resolveUpdateFeedUrl(baseUrl)).toString()
  const response = await fetcher(source, { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`Update metadata request failed: HTTP ${response.status}`)
  return { version: parseFeedVersion(await response.text()), source }
}
