import { app, BrowserWindow, dialog, ipcMain, safeStorage } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createHash } from 'crypto'
import { embeddingPrefixForModel, estimateMemoryNeed, fitBadge, isAllowedHuggingFaceUrl, isGguf, recommendModels, sanitizeModelFileName, type LocalHardware, type LocalModelRecord } from '../src/lib/localModels'
import { appendDiagnosticsLog } from './diagnostics'
import { confirmAgentAction } from './approvalDialog'
import { cleanPartialModels, downloadModelFile, type DownloadRequest } from './localModelsDownload'
import { listHuggingFaceGgufFiles } from './localModelsHf'
import { setSemanticEmbedder } from './memoryStore'
import { SemanticEmbeddingSlot, prefixedEmbedding } from './semanticEmbedding'
import { loadRuntimeSettings } from './handlers/settings'

type LocalState = { enabled: boolean; contextSize: number; threads: number; idleUnloadMinutes: number; defaultModelId?: string; models: LocalModelRecord[] }
const defaultState = (): LocalState => ({ enabled: false, contextSize: 4096, threads: Math.max(1, Math.min(os.cpus().length, 8)), idleUnloadMinutes: 15, models: [] })
let runtime: any = null
let llamaInstancePromise: Promise<any> | null = null
let runtimeModel: any = null
let runtimeContext: any = null
let runtimeSession: any = null
const embeddingSlot = new SemanticEmbeddingSlot()
let embeddingModel: LocalModelRecord | null = null
let runtimeNeedBytes = 0
const activeDownloads = new Map<string, AbortController>()
const downloadStatuses = new Map<string, { status: 'starting' | 'downloading' | 'done' | 'error' | 'cancelled'; bytes: number; total: number; error?: string }>()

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
async function requireApproval(event: Electron.IpcMainInvokeEvent, title: string, detail: string): Promise<void> {
  const owner = BrowserWindow.fromWebContents(event.sender)
  const approval = await confirmAgentAction(owner, title, detail)
  if (approval.action !== 'approve') throw new Error('User declined local-model operation.')
}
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
async function getLlamaInstance(llama: any): Promise<any> {
  if (!llamaInstancePromise) {
    const started = Date.now()
    llamaInstancePromise = llama.getLlama().then((value: any) => { audit(`Embedding/chat getLlama completed in ${Date.now() - started}ms`); return value })
  }
  return llamaInstancePromise
}
async function loadModel(model: LocalModelRecord, state: LocalState, override = false) {
  const fit = withFit(model, state)
  if (fit.fit === 'too-heavy' && !override) { audit(`Heavy model load cancelled: ${model.id}`); throw new Error(`Model needs approximately ${Math.ceil(fit.estimatedNeedBytes / 1_073_741_824 * 10) / 10} GB but only ${Math.ceil(hardware().freeRamBytes / 1_073_741_824 * 10) / 10} GB RAM is free. Cancelled.`) }
  if (fit.fit === 'too-heavy' && override) audit(`Heavy model override accepted: ${model.id}`)
  if (fit.estimatedNeedBytes > hardware().totalRamBytes) throw new Error('Model needs more memory than total RAM. Choose a smaller quantization or model.')
  const llama = await loadRuntime()
  const llamaInstance = await getLlamaInstance(llama)
  runtimeModel = await llamaInstance.loadModel({ modelPath: model.filePath })
  runtimeContext = await runtimeModel.createContext({ contextSize: state.contextSize, threads: state.threads })
  runtimeSession = new llama.LlamaChatSession({ contextSequence: runtimeContext.getSequence?.() || runtimeContext })
  runtimeNeedBytes = fit.estimatedNeedBytes
  return { success: true }
}

export async function cancelLocalModelActivity(): Promise<void> {
  for (const [id, controller] of activeDownloads) { controller.abort(); downloadStatuses.set(id, { ...(downloadStatuses.get(id) || { bytes: 0, total: 0 }), status: 'cancelled' }) }
  activeDownloads.clear()
  await unloadLocalModel()
}

async function unloadLocalModel(): Promise<void> {
  runtimeSession = null; runtimeContext = null; runtimeNeedBytes = 0
  if (runtimeModel?.dispose) await runtimeModel.dispose()
  runtimeModel = null
}

function isEmbeddingModel(model: LocalModelRecord): boolean { return /embed|nomic|bge/i.test(model.name) }

export async function unloadSemanticEmbedding(): Promise<void> {
  await embeddingSlot.unload()
  embeddingModel = null
  setSemanticEmbedder(null)
}

/** Load the shared local embedding slot for the first installed embedding model. */
async function loadSemanticEmbeddingModel(settings: { semanticMemoryModelId?: string }): Promise<LocalModelRecord | null> {
  const state = await loadState()
  const selected = state.models.find((item) => item.id === settings.semanticMemoryModelId && isEmbeddingModel(item)) || state.models.find(isEmbeddingModel)
  if (!selected) return null
  if (embeddingModel?.id === selected.id && embeddingSlot.loaded) return selected
  const llama = await loadRuntime()
  const llamaInstance = await getLlamaInstance(llama)
  const loadStarted = Date.now()
  const model = await llamaInstance.loadModel({ modelPath: selected.filePath })
  audit(`Embedding loadModel completed in ${Date.now() - loadStarted}ms`)
  const contextStarted = Date.now()
  const context = await model.createEmbeddingContext()
  audit(`Embedding createEmbeddingContext completed in ${Date.now() - contextStarted}ms`)
  const prefix = embeddingPrefixForModel(selected)
  await embeddingSlot.load({ modelId: selected.id, embed: async (text) => { const started = Date.now(); const result = await context.getEmbeddingFor(text); audit(`Embedding getEmbeddingFor completed in ${Date.now() - started}ms`); return result.vector }, dispose: async () => { await context.dispose?.(); await model.dispose?.() } })
  embeddingModel = selected
  const prefixed = prefixedEmbedding(embeddingSlot, prefix)
  setSemanticEmbedder(prefixed.document, selected.id, prefixed.query)
  return selected
}

export async function ensureSemanticEmbedding(): Promise<void> {
  const settings = await loadRuntimeSettings()
  if (settings.semanticMemoryEnabled !== true && settings.semanticIndexEnabled !== true) { await unloadSemanticEmbedding(); return }
  const selected = await loadSemanticEmbeddingModel(settings)
  if (!selected) { await unloadSemanticEmbedding(); return }
}

export type SemanticEmbeddingAccess = {
  modelId: string
  embedDocument: (text: string) => Promise<number[] | null>
  embedQuery: (text: string) => Promise<number[] | null>
}

/**
 * Shared access to the existing local SemanticEmbeddingSlot for opt-in features
 * such as the semantic codebase index (#88). No second runtime and no download.
 */
export async function acquireSemanticEmbedding(): Promise<SemanticEmbeddingAccess> {
  const settings = await loadRuntimeSettings()
  let selected: LocalModelRecord | null = null
  try { selected = await loadSemanticEmbeddingModel(settings) } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Local embedding model is unavailable (${detail}). Keyword search stays active.`)
  }
  if (!selected) throw new Error('No local embedding model is installed. Download a small embedding GGUF in Settings → Models → Local models. Keyword search stays active.')
  const prefixed = prefixedEmbedding(embeddingSlot, embeddingPrefixForModel(selected))
  const modelId = selected.id
  return { modelId, embedDocument: async (text) => prefixed.document(text), embedQuery: async (text) => prefixed.query(text) }
}

let semanticLoadPromise: Promise<void> | null = null
let semanticLoadNotice = ''
export function semanticLoadNoticeForUi(): string { return semanticLoadNotice }
export function ensureSemanticEmbeddingInBackground(): void {
  if (semanticLoadPromise) return
  semanticLoadNotice = ''
  semanticLoadPromise = Promise.race([
    ensureSemanticEmbedding(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Embedding model load timed out; using keyword search until it is available.')), 30_000)),
  ]).catch((error) => { semanticLoadNotice = error instanceof Error ? error.message : 'Embedding model unavailable; using keyword search.' }).finally(() => { semanticLoadPromise = null })
}

export async function chatLocalModel(prompt: string, onChunk?: (text: string) => void, options: { signal?: AbortSignal; maxTokens?: number } = {}): Promise<string> {
  await ensureEnabled()
  if (!runtimeSession) throw new Error('Load a built-in local model first.')
  if (runtimeNeedBytes > 0 && os.freemem() < Math.max(128 * 1024 * 1024, runtimeNeedBytes * 0.25)) {
    runtimeSession = null; runtimeContext = null; if (runtimeModel?.dispose) await runtimeModel.dispose(); runtimeModel = null
    audit('Generation stopped because free RAM fell below the safety threshold; model unloaded.')
    throw new Error('Generation stopped because free RAM fell below the safety threshold; the model was unloaded.')
  }
  let full = ''
  const content = await runtimeSession.prompt(String(prompt).slice(0, 12000), {
    onTextChunk: (chunk: string) => { full += chunk; onChunk?.(chunk) },
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.maxTokens ? { maxTokens: options.maxTokens } : {}),
  })
  return full || String(content || '')
}

export function registerLocalModelHandlers() {
  void cleanPartialModels(modelsDir()).catch(() => {})
  ipcMain.handle('localModels:status', async (_event, downloadId?: string) => {
    if (downloadId) return downloadStatuses.get(downloadId) || { status: 'error', bytes: 0, total: 0, error: 'Unknown download.' }
    const state = await loadState(); return { enabled: state.enabled, hardware: hardware(), settings: { contextSize: state.contextSize, threads: state.threads, idleUnloadMinutes: state.idleUnloadMinutes }, models: state.models.map((model) => withFit(model, state)), recommendations: recommendModels(hardware(), state.contextSize) }
  })
  ipcMain.handle('localModels:saveSettings', async (_event, patch: Partial<LocalState>) => { const state = await loadState(); const next = { ...state, ...patch, enabled: patch.enabled === true, contextSize: Math.max(512, Math.min(131072, Number(patch.contextSize || state.contextSize))), threads: Math.max(1, Math.min(os.cpus().length, Number(patch.threads || state.threads))), idleUnloadMinutes: Math.max(0, Math.min(240, Number(patch.idleUnloadMinutes ?? state.idleUnloadMinutes))) }; await saveState(next); return { success: true } })
  ipcMain.handle('localModels:setHfToken', async (_event, token: string) => { if (!safeStorage.isEncryptionAvailable()) throw new Error('OS credential storage is unavailable.'); const value = String(token || '').trim(); if (!value) { await fs.promises.rm(hfTokenPath(), { force: true }); return { success: true, configured: false } } await fs.promises.writeFile(hfTokenPath(), safeStorage.encryptString(value)); return { success: true, configured: true } })
  ipcMain.handle('localModels:clearHfToken', async () => { await fs.promises.rm(hfTokenPath(), { force: true }); return { success: true } })
  ipcMain.handle('localModels:pickFile', async () => { const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'GGUF models', extensions: ['gguf'] }] }); return result.canceled ? { cancelled: true } : { path: result.filePaths[0] } })
  ipcMain.handle('localModels:addFile', async (_event, filePath: string, mode: 'copy' | 'reference') => {
    const state = await ensureEnabled(); const stat = await fs.promises.stat(filePath); if (hardware().freeDiskBytes > 0 && stat.size > hardware().freeDiskBytes) throw new Error('Not enough free disk space for this model.') ; const magic = await fs.promises.open(filePath, 'r'); const header = Buffer.alloc(4); await magic.read(header, 0, 4, 0); await magic.close(); if (!isGguf(header)) throw new Error('Selected file is not a valid GGUF model.')
    const safeName = sanitizeModelFileName(path.basename(filePath)); const target = mode === 'copy' ? path.resolve(modelsDir(), safeName) : filePath; if (mode === 'copy' && !target.startsWith(path.resolve(modelsDir()) + path.sep)) throw new Error('Model path escapes the local models directory.'); if (mode === 'copy') { await fs.promises.mkdir(modelsDir(), { recursive: true }); await fs.promises.copyFile(filePath, target) }
    const model = { id: createHash('sha1').update(target).digest('hex').slice(0, 12), name: path.basename(filePath, '.gguf'), filePath: target, sizeBytes: stat.size, source: 'file' as const, quant: /q\d[_-][km]/i.exec(filePath)?.[0] }
    state.models = [...state.models.filter((item) => item.filePath !== target), model]; await saveState(state); return withFit(model, state)
  })
  ipcMain.handle('localModels:delete', async (event, id: string) => { const state = await ensureEnabled(); const model = state.models.find((item) => item.id === id); if (!model) throw new Error('Model not found.'); await requireApproval(event, 'Approve local model deletion', `Delete local model ${model.name}? This removes the local model file when it was copied into user data.`); if (model.source === 'file' && model.filePath.startsWith(modelsDir())) await fs.promises.rm(model.filePath, { force: true }); if (isEmbeddingModel(model) && embeddingModel?.id === id) await unloadSemanticEmbedding(); state.models = state.models.filter((item) => item.id !== id); if (state.defaultModelId === id) delete state.defaultModelId; await saveState(state); return { success: true } })
  ipcMain.handle('localModels:load', async (event, id: string) => { const state = await ensureEnabled(); const model = state.models.find((item) => item.id === id); if (!model) throw new Error('Model not found.'); const fit = withFit(model, state); if (fit.fit === 'too-heavy') await requireApproval(event, 'Approve heavy local model load', `Load ${model.name}? Estimated memory is ${Math.ceil(fit.estimatedNeedBytes / 1_073_741_824 * 10) / 10} GB. This may freeze the app; Cancel is the safe default.`); await loadModel(model, state, fit.fit === 'too-heavy'); state.defaultModelId = id; state.models = state.models.map((item) => ({ ...item, loaded: item.id === id })); await saveState(state); return { success: true, model: withFit(model, state) } })
  ipcMain.handle('localModels:unload', async () => { await unloadLocalModel(); return { success: true } })
  ipcMain.handle('localModels:chat', async (_event, prompt: string) => { try { return { content: await chatLocalModel(prompt) } } catch (error) { return { error: error instanceof Error ? error.message : 'Local model request failed.' } } })
  ipcMain.handle('localModels:hfList', async (_event, repoOrUrl: string) => {
    return listHuggingFaceGgufFiles(repoOrUrl, async (input, init) => { const token = await readHfToken(); return fetch(input, { ...init, headers: { ...(init?.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } }) })
  })
  ipcMain.handle('localModels:download', async (event, request: { url: string; name: string; sizeBytes?: number; sha256?: string; id?: string }) => {
    const state = await ensureEnabled(); const safeName = sanitizeModelFileName(request.name)
    if (!isAllowedHuggingFaceUrl(request.url)) throw new Error('Only huggingface.co HTTPS URLs are allowed.')
    if (request.sizeBytes && hardware().freeDiskBytes > 0 && request.sizeBytes > hardware().freeDiskBytes) throw new Error('Not enough free disk space for this model.')
    await requireApproval(event, 'Approve local model download', `Download ${safeName} from Hugging Face? This writes a model file to local user data.`)
    const downloadId = request.id || `${safeName}-${Date.now()}`
    downloadStatuses.set(downloadId, { status: 'starting', bytes: 0, total: request.sizeBytes || 0 })
    void downloadModelInBackground(event.sender, request, downloadId).catch(() => {})
    return { downloadId }
  })
  ipcMain.handle('localModels:cancel', async (_event, id: string) => { activeDownloads.get(id)?.abort(); activeDownloads.delete(id); await fs.promises.rm(path.join(modelsDir(), `${sanitizeModelFileName(id)}.part`), { force: true }).catch(() => {}); downloadStatuses.set(id, { ...(downloadStatuses.get(id) || { bytes: 0, total: 0 }), status: 'cancelled' }); return { success: true } })
  ipcMain.handle('localModels:cancelDownload', async (_event, id: string) => { activeDownloads.get(id)?.abort(); activeDownloads.delete(id); await fs.promises.rm(path.join(modelsDir(), `${sanitizeModelFileName(id)}.part`), { force: true }).catch(() => {}); downloadStatuses.set(id, { ...(downloadStatuses.get(id) || { bytes: 0, total: 0 }), status: 'cancelled' }); return { success: true } })
}

async function downloadModelInBackground(sender: Electron.WebContents, request: { url: string; name: string; sizeBytes?: number; sha256?: string; id?: string }, downloadId: string) {
  const safeName = sanitizeModelFileName(request.name)
  const root = path.resolve(modelsDir())
  const partial = path.resolve(root, `${safeName}.part`)
  const target = path.resolve(root, safeName)
  try {
    const state = await ensureEnabled()
    await fs.promises.mkdir(root, { recursive: true })
    if (!partial.startsWith(root + path.sep) || !target.startsWith(root + path.sep)) throw new Error('Model path escapes the local models directory.')
    const token = await readHfToken()
    const controller = new AbortController()
    activeDownloads.set(downloadId, controller)
    const result = await downloadModelFile(request, { root, token, signal: controller.signal, onProgress: (bytes, total) => { downloadStatuses.set(downloadId, { status: 'downloading', bytes, total }); sender.send('localModels:progress', { id: downloadId, bytes, total }) } })
    const model = { id: createHash('sha1').update(result.target).digest('hex').slice(0, 12), name: result.safeName.replace(/\.gguf$/i, ''), filePath: result.target, sizeBytes: result.bytes, source: 'huggingface' as const, sha256: request.sha256, embeddingPrefix: embeddingPrefixForModel({ name: result.safeName.replace(/\.gguf$/i, '') }) }
    state.models = [...state.models.filter((item) => item.filePath !== result.target), model]
    await saveState(state)
    downloadStatuses.set(downloadId, { status: 'done', bytes: result.bytes, total: request.sizeBytes || result.bytes })
    sender.send('localModels:done', { id: downloadId, model: withFit(model, state) })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Model download failed.'
    const cancelled = downloadStatuses.get(downloadId)?.status === 'cancelled' || message.includes('aborted')
    await fs.promises.rm(partial, { force: true }).catch(() => {})
    activeDownloads.delete(downloadId)
    downloadStatuses.set(downloadId, { status: cancelled ? 'cancelled' : 'error', bytes: downloadStatuses.get(downloadId)?.bytes || 0, total: request.sizeBytes || 0, ...(cancelled ? {} : { error: message }) })
    if (!cancelled) sender.send('localModels:error', { id: downloadId, error: message })
  } finally {
    activeDownloads.delete(downloadId)
  }
}
