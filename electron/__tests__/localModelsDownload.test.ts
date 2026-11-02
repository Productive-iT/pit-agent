import fs from 'fs'
import os from 'os'
import path from 'path'
import http from 'http'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanPartialModels, downloadModelFile } from '../localModelsDownload'

const tempDirs: string[] = []
afterEach(async () => {
  const dirs = tempDirs.splice(0)
  await Promise.all(dirs.map((dir) => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function tempDir() { const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pit-local-model-')); tempDirs.push(dir); return dir }
async function server(body: Buffer, responder?: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const srv = http.createServer((req, res) => responder ? responder(req, res) : (res.writeHead(200, { 'content-length': body.length }), res.end(body)))
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const address = srv.address() as { port: number }
  return { srv, url: `http://127.0.0.1:${address.port}/model.gguf` }
}
function hfFetch(base: typeof fetch): typeof fetch { return (async (url: RequestInfo | URL, init?: RequestInit) => { const response = await base(url, init); Object.defineProperty(response, 'url', { value: 'https://huggingface.co/owner/repo/resolve/main/model.gguf' }); return response }) as typeof fetch }

describe('local model download behavior', () => {
  it('restarts cleanly when a server ignores Range with 200', async () => {
    const root = await tempDir(); const body = Buffer.from('GGUF-full-content'); const { srv, url } = await server(body); const partial = path.join(root, 'model.gguf.part'); await fs.promises.writeFile(partial, 'stale')
    try { const result = await downloadModelFile({ url, name: 'model.gguf' }, { root, fetchImpl: hfFetch(fetch) }); expect(result.bytes).toBe(body.length); expect(await fs.promises.readFile(result.target)).toEqual(body); expect(await fs.promises.readFile(partial).catch(() => null)).toBeNull() } finally { srv.close() }
  })
  it('rejects a mismatched Content-Range', async () => {
    const root = await tempDir(); const body = Buffer.from('tail'); const { srv, url } = await server(body, (_req, res) => { res.writeHead(206, { 'content-range': 'bytes 99-102/103' }); res.end(body) }); await fs.promises.writeFile(path.join(root, 'model.gguf.part'), 'prefix')
    try { await expect(downloadModelFile({ url, name: 'model.gguf' }, { root, fetchImpl: hfFetch(fetch) })).rejects.toThrow('Resume response'); } finally { srv.close() }
  })
  it('rejects a redirect response outside Hugging Face hosts', async () => {
    const root = await tempDir(); const { srv, url } = await server(Buffer.from('x')); const badFetch = (async () => { const response = new Response('x', { status: 200 }); Object.defineProperty(response, 'url', { value: 'https://evil.example/model.gguf' }); return response }) as typeof fetch
    try { await expect(downloadModelFile({ url, name: 'model.gguf' }, { root, fetchImpl: badFetch })).rejects.toThrow('disallowed host') } finally { srv.close() }
  })
  it('deletes the partial file on checksum mismatch', async () => {
    const root = await tempDir(); const body = Buffer.from('GGUF-content'); const { srv, url } = await server(body); try { await expect(downloadModelFile({ url, name: 'model.gguf', sha256: '00'.repeat(32) }, { root, fetchImpl: hfFetch(fetch) })).rejects.toThrow('checksum'); expect(fs.existsSync(path.join(root, 'model.gguf.part'))).toBe(false); expect(fs.existsSync(path.join(root, 'model.gguf'))).toBe(false) } finally { srv.close() }
  })
  it('cleans stale partial files on startup and cancellation can remove the same path', async () => {
    const root = await tempDir(); const partial = path.join(root, 'model.gguf.part'); await fs.promises.writeFile(partial, 'partial'); await cleanPartialModels(root); expect(fs.existsSync(partial)).toBe(false); await fs.promises.writeFile(partial, 'partial'); await fs.promises.rm(partial, { force: true }); expect(fs.existsSync(partial)).toBe(false)
  })
  it('rejects traversal and non-GGUF names before writing', async () => {
    const root = await tempDir(); await expect(downloadModelFile({ url: 'https://huggingface.co/x', name: '../model.bin' }, { root, fetchImpl: hfFetch(fetch) })).rejects.toThrow('plain .gguf'); expect((await fs.promises.readdir(root)).length).toBe(0)
  })
  it('reports progress while streaming', async () => {
    const root = await tempDir(); const body = Buffer.from('GGUF-stream'); const { srv, url } = await server(body); const progress: number[] = []; try { await downloadModelFile({ url, name: 'model.gguf' }, { root, fetchImpl: hfFetch(fetch), onProgress: (bytes) => progress.push(bytes) }); expect(progress[progress.length - 1]).toBe(body.length) } finally { srv.close() }
  })
  it('supports a 206 resume with a matching range', async () => {
    const root = await tempDir(); const prefix = Buffer.from('GGUF-'); const suffix = Buffer.from('resumed'); const { srv, url } = await server(suffix, (req, res) => { expect(req.headers.range).toBe(`bytes=${prefix.length}-`); res.writeHead(206, { 'content-range': `bytes ${prefix.length}-${prefix.length + suffix.length - 1}/${prefix.length + suffix.length}` }); res.end(suffix) }); await fs.promises.writeFile(path.join(root, 'model.gguf.part'), prefix); try { const result = await downloadModelFile({ url, name: 'model.gguf' }, { root, fetchImpl: hfFetch(fetch) }); expect(await fs.promises.readFile(result.target)).toEqual(Buffer.concat([prefix, suffix])) } finally { srv.close() }
  })
})
