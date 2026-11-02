import fs from 'fs'
import path from 'path'
import { createHash } from 'crypto'
import { isAllowedHuggingFaceUrl, sanitizeModelFileName } from '../src/lib/localModels'

export type DownloadRequest = { url: string; name: string; sizeBytes?: number; sha256?: string; id?: string }
export type DownloadOptions = {
  root: string
  token?: string
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  onProgress?: (bytes: number, total: number) => void
}

function localPath(root: string, name: string): { safeName: string; partial: string; target: string } {
  const safeName = sanitizeModelFileName(name)
  const resolvedRoot = path.resolve(root)
  const partial = path.resolve(resolvedRoot, `${safeName}.part`)
  const target = path.resolve(resolvedRoot, safeName)
  if (!partial.startsWith(resolvedRoot + path.sep) || !target.startsWith(resolvedRoot + path.sep)) throw new Error('Model path escapes the local models directory.')
  return { safeName, partial, target }
}

export async function downloadModelFile(request: DownloadRequest, options: DownloadOptions): Promise<{ safeName: string; target: string; bytes: number }> {
  const { safeName, partial, target } = localPath(options.root, request.name)
  await fs.promises.mkdir(options.root, { recursive: true })
  let existing = fs.existsSync(partial) ? (await fs.promises.stat(partial)).size : 0
  const token = options.token
  const fetchImpl = options.fetchImpl || fetch
  const headers: Record<string, string> = { ...(existing ? { Range: `bytes=${existing}-` } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }
  let response = await fetchImpl(request.url, { headers, signal: options.signal })
  if (!isAllowedHuggingFaceUrl(response.url)) throw new Error('Hugging Face redirected to a disallowed host.')
  if (existing && response.status !== 206) {
    await fs.promises.rm(partial, { force: true })
    existing = 0
    response = await fetchImpl(request.url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: options.signal })
    if (!isAllowedHuggingFaceUrl(response.url)) throw new Error('Hugging Face redirected to a disallowed host.')
  }
  if (existing) {
    const range = response.headers.get('content-range') || ''
    const start = Number(/^bytes (\d+)-/i.exec(range)?.[1] || -1)
    if (start !== existing) throw new Error('Resume response did not match the existing partial file.')
  }
  if (!response.ok || !response.body) throw new Error(`Model download failed (${response.status}).`)
  const file = await fs.promises.open(partial, existing ? 'a' : 'w')
  const hash = createHash('sha256')
  let total = existing
  try {
    if (existing) {
      const prior = fs.createReadStream(partial, { start: 0, end: existing - 1 })
      for await (const chunk of prior) hash.update(chunk as Buffer)
    }
    const reader = response.body.getReader()
    while (true) {
      const next = await reader.read()
      if (next.done) break
      const chunk = Buffer.from(next.value)
      await file.write(chunk)
      hash.update(chunk)
      total += chunk.length
      options.onProgress?.(total, request.sizeBytes || 0)
    }
  } finally {
    await file.close()
  }
  if (request.sha256 && hash.digest('hex') !== request.sha256) {
    await fs.promises.rm(partial, { force: true })
    throw new Error('Model checksum did not match Hugging Face metadata.')
  }
  await fs.promises.rename(partial, target)
  return { safeName, target, bytes: total }
}

export async function cleanPartialModels(root: string): Promise<void> {
  await fs.promises.mkdir(root, { recursive: true })
  const entries = await fs.promises.readdir(root, { withFileTypes: true })
  await Promise.all(entries.filter((entry) => entry.isFile() && entry.name.endsWith('.part')).map((entry) => fs.promises.rm(path.join(root, entry.name), { force: true })))
}
