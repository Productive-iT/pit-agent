import { app, dialog, ipcMain, safeStorage } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createHash } from 'crypto'
import { estimateMemoryNeed, fitBadge, isAllowedHuggingFaceUrl, isGguf, recommendModels, type LocalHardware, type LocalModelRecord } from '../src/lib/localModels'
import { appendDiagnosticsLog } from './diagnostics'

type LocalState = { enabled: boolean; contextSize: number; threads: number; idleUnloadMinutes: number; defaultModelId?: string; models: LocalModelRecord[] }
const defaultState = (): LocalState => ({ enabled: false, contextSize: 4096, threads: Math.max(1, Math.min(os.cpus().length, 8)), idleUnloadMinutes: 15, models: [] })
let runtime: any = null
let runtimeModel: any = null
let runtimeContext: any = null
let runtimeSession: any = null
let runtimeNeedBytes = 0
const activeDownloads = new Map<string, AbortController>()

function statePath() { return path.join(app.getPath('userData'), 'local-models.json') }
function modelsDir() { return path.join(app.getPath('userData'), 'models') }
function hfTokenPath() { return path.join(app.getPath('userData'), 'hf-token.enc') }
async function readHfToken(): Promise<string | undefined> {
  if (!safeStorage.isEncryptionAvailable()) return undefined
  try { return safeStorage.decryptString(await fs.promises.readFile(hfTokenPath())) } catch { return undefined }
}
async function loadState(): Promise<LocalState> {
  try { return { ...defaultState(), ...JSON.parse(await fs.promises.readFile(statePath(), 'utf8')) } } catch { return defaultState() }
}
async function saveState(state: LocalState) { await fs.promises.mkdir(path.dirname(statePath()), { recursive: true }); await fs.promises.writeFile(statePath(), JSON.stringify(state, null, 2), 'utf8') }
function audit(message: string) { try { appendDiagnosticsLog(app.getPath('userData'), { source: 'main', severity: 'info', message }) } catch {} }
function hardware(): LocalHardware {
  let freeDiskBytes = 0
  try { const stats = fs.statfsSync(app.getPath('userData')); freeDiskBytes = Number(stats.bavail) * Number(stats.bsize) } catch { /* disk probing is best effort */ }
  return { totalRamBytes: os.totalmem(), freeRamBytes: os.freemem(), cpuCores: os.cpus().length, freeDiskBytes }
}
function withFit(model: LocalModelRecord, state: LocalState) {
  const hw = hardware(); const estimatedNeedBytes = estimateMemoryNeed(model.sizeBytes, state.contextSize)
  return { ...model, estimatedNeedBytes, fit: fitBadge(estimatedNeedBytes, hw) }
}
async function ensureEnabled() { const state = await loadState(); if (!state.enabled) throw new Error('Built-in local models are disabled. Enable them in Settings > Models > Local models.') ; return state }
async function loadRuntime() {
  if (runtime) return runtime
  try { runtime = await import('node-llama-cpp'); return runtime } catch { throw new Error('Built-in local runtime is unavailable in this build.') }
}
async function loadModel(model: LocalModelRecord, state: LocalState, override = false) {
  const fit = withFit(model, state)
  if (fit.fit === 'too-heavy' && !override) { audit(`Heavy model load cancelled: ${model.id}`); throw new Error(`Model needs approximately ${Math.ceil(fit.estimatedNeedBytes / 1_073_741_824 * 10) / 10} GB but only ${Math.ceil(hardware().freeRamBytes / 1_073_741_824 * 10) / 10} GB RAM is free. Cancelled.`) }
  if (fit.fit === 'too-heavy' && override) audit(`Heavy model override accepted: ${model.id}`)
  if (fit.estimatedNeedBytes > hardware().totalRamBytes) throw new Error('Model needs more memory than total RAM. Choose a smaller quantization or model.')
  const llama = await loadRuntime()
  const llamaInstance = await llama.getLlama()
  runtimeModel = await llamaInstance.loadModel({ modelPath: model.filePath })
  runtimeContext = await runtimeModel.createContext({ contextSize: state.contextSize, threads: state.threads })
  runtimeSession = new llama.LlamaChatSession({ contextSequence: runtimeContext.getSequence?.() || runtimeContext })
  runtimeNeedBytes = fit.estimatedNeedBytes
  return { success: true }
}

export async function chatLocalModel(prompt: string, onChunk?: (text: string) => void): Promise<string> {
  await ensureEnabled()
  if (!runtimeSession) throw new Error('Load a built-in local model first.')
  if (runtimeNeedBytes > 0 && os.freemem() < Math.max(128 * 1024 * 1024, runtimeNeedBytes * 0.25)) {
    runtimeSession = null; runtimeContext = null; if (runtimeModel?.dispose) await runtimeModel.dispose(); runtimeModel = null
    audit('Generation stopped because free RAM fell below the safety threshold; model unloaded.')
    throw new Error('Generation stopped because free RAM fell below the safety threshold; the model was unloaded.')
  }
  let full = ''
  const content = await runtimeSession.prompt(String(prompt).slice(0, 12000), { onTextChunk: (chunk: string) => { full += chunk; onChunk?.(chunk) } })
  return full || String(content || '')
}

export function registerLocalModelHandlers() {
  void fs.promises.mkdir(modelsDir(), { recursive: true }).then(async () => {
    const entries = await fs.promises.readdir(modelsDir(), { withFileTypes: true })
    await Promise.all(entries.filter((entry) => entry.isFile() && entry.name.endsWith('.part')).map((entry) => fs.promises.rm(path.join(modelsDir(), entry.name), { force: true })))
  }).catch(() => {})
  ipcMain.handle('localModels:status', async () => {
    const state = await loadState(); return { enabled: state.enabled, hardware: hardware(), settings: { contextSize: state.contextSize, threads: state.threads, idleUnloadMinutes: state.idleUnloadMinutes }, models: state.models.map((model) => withFit(model, state)), recommendations: recommendModels(hardware(), state.contextSize) }
  })
  ipcMain.handle('localModels:saveSettings', async (_event, patch: Partial<LocalState>) => { const state = await loadState(); const next = { ...state, ...patch, enabled: patch.enabled === true, contextSize: Math.max(512, Math.min(131072, Number(patch.contextSize || state.contextSize))), threads: Math.max(1, Math.min(os.cpus().length, Number(patch.threads || state.threads))), idleUnloadMinutes: Math.max(0, Math.min(240, Number(patch.idleUnloadMinutes ?? state.idleUnloadMinutes))) }; await saveState(next); return { success: true } })
  ipcMain.handle('localModels:setHfToken', async (_event, token: string) => { if (!safeStorage.isEncryptionAvailable()) throw new Error('OS credential storage is unavailable.'); const value = String(token || '').trim(); if (!value) { await fs.promises.rm(hfTokenPath(), { force: true }); return { success: true, configured: false } } await fs.promises.writeFile(hfTokenPath(), safeStorage.encryptString(value)); return { success: true, configured: true } })
  ipcMain.handle('localModels:clearHfToken', async () => { await fs.promises.rm(hfTokenPath(), { force: true }); return { success: true } })
  ipcMain.handle('localModels:pickFile', async () => { const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'GGUF models', extensions: ['gguf'] }] }); return result.canceled ? { cancelled: true } : { path: result.filePaths[0] } })
  ipcMain.handle('localModels:addFile', async (_event, filePath: string, mode: 'copy' | 'reference') => {
    const state = await ensureEnabled(); const stat = await fs.promises.stat(filePath); if (hardware().freeDiskBytes > 0 && stat.size > hardware().freeDiskBytes) throw new Error('Not enough free disk space for this model.') ; const magic = await fs.promises.open(filePath, 'r'); const header = Buffer.alloc(4); await magic.read(header, 0, 4, 0); await magic.close(); if (!isGguf(header)) throw new Error('Selected file is not a valid GGUF model.')
    const target = mode === 'copy' ? path.join(modelsDir(), path.basename(filePath)) : filePath; if (mode === 'copy') { await fs.promises.mkdir(modelsDir(), { recursive: true }); await fs.promises.copyFile(filePath, target) }
    const model = { id: createHash('sha1').update(target).digest('hex').slice(0, 12), name: path.basename(filePath, '.gguf'), filePath: target, sizeBytes: stat.size, source: 'file' as const, quant: /q\d[_-][km]/i.exec(filePath)?.[0] }
    state.models = [...state.models.filter((item) => item.filePath !== target), model]; await saveState(state); return withFit(model, state)
  })
  ipcMain.handle('localModels:delete', async (_event, id: string, approved: boolean) => { if (!approved) throw new Error('Model deletion requires approval.') ; const state = await ensureEnabled(); const model = state.models.find((item) => item.id === id); if (!model) throw new Error('Model not found.'); if (model.source === 'file' && model.filePath.startsWith(modelsDir())) await fs.promises.rm(model.filePath, { force: true }); state.models = state.models.filter((item) => item.id !== id); if (state.defaultModelId === id) delete state.defaultModelId; await saveState(state); return { success: true } })
  ipcMain.handle('localModels:load', async (_event, id: string, override = false) => { const state = await ensureEnabled(); const model = state.models.find((item) => item.id === id); if (!model) throw new Error('Model not found.'); await loadModel(model, state, override); state.defaultModelId = id; state.models = state.models.map((item) => ({ ...item, loaded: item.id === id })); await saveState(state); return { success: true, model: withFit(model, state) } })
  ipcMain.handle('localModels:unload', async () => { runtimeSession = null; runtimeContext = null; runtimeNeedBytes = 0; if (runtimeModel?.dispose) await runtimeModel.dispose(); runtimeModel = null; return { success: true } })
  ipcMain.handle('localModels:chat', async (_event, prompt: string) => { try { return { content: await chatLocalModel(prompt) } } catch (error) { return { error: error instanceof Error ? error.message : 'Local model request failed.' } } })
  ipcMain.handle('localModels:hfList', async (_event, repoOrUrl: string) => {
    const url = repoOrUrl.startsWith('https://') ? repoOrUrl : `https://huggingface.co/api/models/${repoOrUrl}`; if (!isAllowedHuggingFaceUrl(url)) throw new Error('Only huggingface.co HTTPS URLs are allowed.'); const token = await readHfToken(); const response = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} }); if (!response.ok) throw new Error(`Hugging Face returned ${response.status}.`); const data: any = await response.json(); const siblings = Array.isArray(data.siblings) ? data.siblings : []; return siblings.filter((item: any) => typeof item.rfilename === 'string' && item.rfilename.toLowerCase().endsWith('.gguf')).map((item: any) => ({ name: item.rfilename, url: `https://huggingface.co/${data.id || repoOrUrl}/resolve/main/${encodeURIComponent(item.rfilename)}`, sizeBytes: Number(item.size || 0), sha256: item.lfs?.oid }))
  })
  ipcMain.handle('localModels:download', async (event, request: { url: string; name: string; sizeBytes?: number; sha256?: string; approved: boolean; id?: string }) => {
    if (!request.approved) throw new Error('Model downloads require approval.'); const state = await ensureEnabled(); if (!isAllowedHuggingFaceUrl(request.url)) throw new Error('Only huggingface.co HTTPS URLs are allowed.'); if (request.sizeBytes && hardware().freeDiskBytes > 0 && request.sizeBytes > hardware().freeDiskBytes) throw new Error('Not enough free disk space for this model.'); await fs.promises.mkdir(modelsDir(), { recursive: true }); const partial = path.join(modelsDir(), `${request.name}.part`); const target = path.join(modelsDir(), request.name); const existing = fs.existsSync(partial) ? (await fs.promises.stat(partial)).size : 0; const token = await readHfToken(); const headers: Record<string, string> = { ...(existing ? { Range: `bytes=${existing}-` } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }; const controller = new AbortController(); const downloadId = request.id || request.name; activeDownloads.set(downloadId, controller); const response = await fetch(request.url, { headers, signal: controller.signal }); if (!response.ok || !response.body) { activeDownloads.delete(downloadId); throw new Error(`Model download failed (${response.status}).`) } const file = await fs.promises.open(partial, 'a'); const reader = response.body.getReader(); let total = existing; try { while (true) { const next = await reader.read(); if (next.done) break; await file.write(next.value); total += next.value.byteLength; event.sender.send('localModels:progress', { id: downloadId, bytes: total, total: request.sizeBytes || 0 }) } } finally { await file.close(); activeDownloads.delete(downloadId) } await fs.promises.rename(partial, target); if (request.sha256) { const hash = createHash('sha256').update(await fs.promises.readFile(target)).digest('hex'); if (hash !== request.sha256) { await fs.promises.rm(target, { force: true }); throw new Error('Model checksum did not match Hugging Face metadata.') } } const model = { id: createHash('sha1').update(target).digest('hex').slice(0, 12), name: request.name.replace(/\.gguf$/i, ''), filePath: target, sizeBytes: total, source: 'huggingface' as const }; state.models = [...state.models.filter((item) => item.filePath !== target), model]; await saveState(state); return withFit(model, state) })
  ipcMain.handle('localModels:cancelDownload', async (_event, id: string) => { activeDownloads.get(id)?.abort(); activeDownloads.delete(id); await fs.promises.rm(path.join(modelsDir(), `${id}.part`), { force: true }).catch(() => {}); return { success: true } })
}
