import { buildHuggingFaceFileUrl, isAllowedHuggingFaceUrl } from '../src/lib/localModels'

export type HuggingFaceFile = { name: string; url: string; sizeBytes?: number; sha256?: string }

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

function repoId(value: string): string {
  if (/^https?:\/\//i.test(value)) {
    if (!isAllowedHuggingFaceUrl(value)) throw new Error('Only huggingface.co HTTPS URLs are allowed.')
    return new URL(value).pathname.replace(/^\/api\/models\//, '').replace(/^\//, '').replace(/\/$/, '')
  }
  return value.replace(/^\/+|\/+$/g, '')
}

function sizeOf(item: any): number | undefined {
  const value = Number(item?.size ?? item?.lfs?.size)
  return Number.isFinite(value) && value > 0 ? value : undefined
}

function hashOf(item: any): string | undefined {
  return item?.sha256 || item?.lfs?.sha256 || item?.lfs?.oid
}

export async function listHuggingFaceGgufFiles(repoOrUrl: string, fetchImpl: FetchLike = fetch): Promise<HuggingFaceFile[]> {
  const repo = repoId(repoOrUrl)
  const tokenUrl = `https://huggingface.co/api/models/${repo}?blobs=true`
  if (!isAllowedHuggingFaceUrl(tokenUrl)) throw new Error('Only huggingface.co HTTPS URLs are allowed.')
  const response = await fetchImpl(tokenUrl)
  if (!response.ok) throw new Error(`Hugging Face returned ${response.status}.`)
  const data: any = await response.json()
  const siblings = Array.isArray(data.siblings) ? data.siblings : []
  let files = siblings.filter((item: any) => typeof item.rfilename === 'string' && item.rfilename.toLowerCase().endsWith('.gguf')).map((item: any) => ({ name: item.rfilename, url: buildHuggingFaceFileUrl(data.id || repo, item.rfilename), sizeBytes: sizeOf(item), sha256: hashOf(item) }))
  if (files.some((file: HuggingFaceFile) => file.sizeBytes === undefined)) {
    try {
      const treeResponse = await fetchImpl(`https://huggingface.co/api/models/${repo}/tree/main?recursive=1`)
      if (treeResponse.ok) {
        const tree: any[] = await treeResponse.json()
        const byPath = new Map(tree.filter((item) => typeof item.path === 'string').map((item) => [item.path, item]))
        files = (files as HuggingFaceFile[]).map((file: HuggingFaceFile) => { const item = byPath.get(file.name); return file.sizeBytes === undefined && item ? { ...file, sizeBytes: sizeOf(item), sha256: file.sha256 || hashOf(item) } : file })
      }
    } catch { /* HEAD fallback below */ }
  }
  for (const file of files as HuggingFaceFile[]) {
    if (file.sizeBytes !== undefined) continue
    try {
      if (!isAllowedHuggingFaceUrl(file.url)) throw new Error('Disallowed Hugging Face file URL.')
      const head = await fetchImpl(file.url, { method: 'HEAD', redirect: 'follow' })
      if (head.url && !isAllowedHuggingFaceUrl(head.url)) throw new Error('Hugging Face redirected to a disallowed host.')
      const headerSize = Number(head.headers.get('content-length') || head.headers.get('x-linked-size') || 0)
      if (Number.isFinite(headerSize) && headerSize > 0) file.sizeBytes = headerSize
    } catch { /* unknown size is explicit in the UI */ }
  }
  return files
}
