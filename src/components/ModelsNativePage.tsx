import { useEffect, useState } from 'react'
import { useStore } from '../store'
import type { ProviderConfig } from '../types'
import { getProviderCategory, providerIsConfigured } from '../lib/providers'
import { SMALL_OLLAMA_MODEL, SMALL_OLLAMA_SIZE } from '../../electron/ollamaModels'
import { estimateMemoryNeed, fitBadge } from '../lib/localModels'
import { DEFAULT_PRICING_TABLE, normalizePricingTable } from '../lib/costTable'

export function formatHuggingFaceListError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || '')
  if (/\b(401|403|404)\b/.test(message)) return 'Model file not found or gated on Hugging Face. Check the repository/file or configure access, then try again.'
  return message || 'Hugging Face listing failed.'
}

function ModelCard({ provider, active, onSave, onSelect }: { provider: ProviderConfig; active: boolean; onSave: (next: ProviderConfig, key: string) => Promise<void>; onSelect: () => void }) {
  const [model, setModel] = useState(provider.model)
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl)
  const [key, setKey] = useState('')
  const local = getProviderCategory(provider) === 'local'
  return <section className="pit-settings-group" aria-label={`${provider.name} provider`}>
    <h3>{provider.name}</h3>
    <div className="pit-settings-card">
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Default model</strong><span>{active ? 'Used for new agent conversations.' : 'Select this provider as the active default.'}</span></div><div className="pit-settings-control"><input aria-label={`${provider.name} model`} value={model} onChange={(event) => setModel(event.target.value)} /><button onClick={onSelect}>{active ? 'Active' : 'Use'}</button></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Endpoint</strong><span>OpenAI-compatible base URL for this provider.</span></div><div className="pit-settings-control"><input aria-label={`${provider.name} endpoint`} value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} /></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>{local ? 'Local connection' : 'API key'}</strong><span>{local ? 'Credentials stay on this machine.' : 'Stored in the OS credential store and never shown.'}</span></div><div className="pit-settings-control">{local ? <span>OS local</span> : <input aria-label={`${provider.name} API key`} type="password" value={key} placeholder={provider.hasKey ? 'Stored securely' : 'Enter your API key...'} onChange={(event) => setKey(event.target.value)} />}</div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Provider setup status</strong><span>Configuration and health evidence for this provider.</span></div><div className="pit-settings-control"><span role="status" aria-label="Provider setup status">{providerIsConfigured(provider) ? `${getProviderCategory(provider) === 'local' && !localProviderHasHealthEvidence(provider) ? '⚠' : '✓'} ${providerStatusLabel(provider)} · ${provider.model}` : 'Not configured'}</span></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Save provider</strong><span>Persist model and endpoint; a typed key is passed to secure storage.</span></div><div className="pit-settings-control"><button onClick={() => { void onSave({ ...provider, model, baseUrl }, key) }}>Save Changes</button></div></div>
    </div>
  </section>
}

function bytes(value: number): string { if (!value) return 'Unknown size'; const units = ['B', 'KB', 'MB', 'GB']; let n = value; let i = 0; while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1 }; return `${n.toFixed(i ? 1 : 0)} ${units[i]}` }

function fitLabel(fit: string): string { return fit === 'recommended' ? 'Recommended' : fit === 'possible' ? 'Possible / slow' : 'Too heavy' }

function localProviderHasHealthEvidence(provider: ProviderConfig): boolean {
  return getProviderCategory(provider) === 'local' && (provider.performance?.successes || 0) > 0
}

function providerStatusLabel(provider: ProviderConfig): string {
  if (getProviderCategory(provider) !== 'local') return 'API key set'
  return localProviderHasHealthEvidence(provider) ? 'Local provider verified' : 'Configured · not verified'
}

export default function ModelsNativePage() {
  const { settings, setSettings } = useStore()
  const [message, setMessage] = useState('')
  const [local, setLocal] = useState<any>({ enabled: false, models: [], recommendations: [], settings: { contextSize: 4096, threads: 4, idleUnloadMinutes: 15 }, hardware: {} })
  const [hfRepo, setHfRepo] = useState('')
  const [hfFiles, setHfFiles] = useState<any[]>([])
  const [hfToken, setHfToken] = useState('')
  const [understood, setUnderstood] = useState(false)
  const [download, setDownload] = useState<{ id: string; bytes: number; total: number; error?: string } | null>(null)
  const [downloadCandidate, setDownloadCandidate] = useState<any | null>(null)
  const [downloadUnderstood, setDownloadUnderstood] = useState(false)
  const [pricingText, setPricingText] = useState(() => JSON.stringify(settings.pricingTable || DEFAULT_PRICING_TABLE, null, 2))
  const [pricingMessage, setPricingMessage] = useState('')
  const [installedModels, setInstalledModels] = useState<string[]>([])
  const [pullConsent, setPullConsent] = useState(false)
  const [pulling, setPulling] = useState(false)
  useEffect(() => { void window.api.localModelsStatus?.().then(setLocal).catch(() => {}) }, [])
  const refreshLocal = async () => { const next = await window.api.localModelsStatus?.(); if (next) setLocal(next) }
  useEffect(() => {
    const offProgress = window.api.onLocalModelsProgress?.((progress) => { if (!download || progress.id === download.id) setDownload({ id: progress.id, bytes: progress.bytes, total: progress.total }) })
    const offDone = window.api.onLocalModelsDone?.((payload) => { if (!download || payload.id === download.id) { setDownload(null); setMessage('Model download complete.'); void refreshLocal() } })
    const offError = window.api.onLocalModelsError?.((payload) => { if (!download || payload.id === download.id) { setDownload({ id: payload.id, bytes: 0, total: 0, error: payload.error }); setMessage(payload.error) } })
    return () => { offProgress?.(); offDone?.(); offError?.() }
  }, [download])
  const saveLocal = async (patch: any) => { setLocal((current: any) => ({ ...current, ...patch })); const result = await window.api.localModelsSaveSettings?.(patch); if (result && 'error' in result) { setMessage(result.error); await refreshLocal() } else await refreshLocal() }
  const addLocalFile = async () => { const picked = await window.api.localModelsPickFile?.(); if (!picked?.path) return; const mode = window.confirm('Copy the model into PIT Agent user data? Cancel uses the original file in place.'); const result = await window.api.localModelsAddFile?.(picked.path, mode ? 'copy' : 'reference'); if (result?.error) setMessage(result.error); else { setMessage('GGUF model added.'); await refreshLocal() } }
  const loadLocal = async (model: any) => { setUnderstood(false); const heavy = model.fit === 'too-heavy'; if (heavy && !window.confirm(`This model needs about ${bytes(model.estimatedNeedBytes)}. Cancel is the default. Continue only if you understand the freeze risk.`)) return; if (heavy && !understood) { setMessage('Tick “I understand” before loading a heavy model.'); return } const result = await window.api.localModelsLoad?.(model.id, heavy); if (result?.error) setMessage(result.error); else { setMessage('Local model loaded.'); await refreshLocal() } }
  const deleteLocal = async (model: any) => { const result = await window.api.localModelsDelete?.(model.id); if (result?.error) setMessage(result.error); else await refreshLocal() }
  const fileFit = (file: any) => { const size = Number(file.sizeBytes || 0); if (!size) return undefined; const need = estimateMemoryNeed(size, local.settings?.contextSize || 4096); return { fit: fitBadge(need, local.hardware || { freeRamBytes: 0, totalRamBytes: 0 }), need } }
  const beginDownload = async (file: any) => { const fit = fileFit(file); if (!fit || fit.fit === 'too-heavy') { setDownloadCandidate({ ...file, ...fit }); setDownloadUnderstood(false); return } try { const result = await window.api.localModelsDownload(file); if (result?.error) setMessage(result.error); else if (result?.downloadId) setDownload({ id: result.downloadId, bytes: 0, total: file.sizeBytes || 0 }) } catch (error) { setMessage(error instanceof Error ? error.message : 'Download failed.') } }
  const confirmDownload = async () => { if (!downloadCandidate || !downloadUnderstood) return; const file = downloadCandidate; setDownloadCandidate(null); try { const result = await window.api.localModelsDownload(file); if (result?.error) setMessage(result.error); else if (result?.downloadId) setDownload({ id: result.downloadId, bytes: 0, total: file.sizeBytes || 0 }) } catch (error) { setMessage(error instanceof Error ? error.message : 'Download failed.') } }
  const saveProvider = async (provider: ProviderConfig, key: string) => {
    const next = { ...settings, activeProvider: settings.activeProvider, providers: settings.providers.map((item) => item.id === provider.id ? { ...item, ...provider, ...(key ? { apiKey: key } : {}) } : item) }
    const result = await window.api.saveSettings(next)
    if ('error' in result) setMessage(result.error)
    else { setSettings({ ...next, providers: next.providers.map((item) => ({ ...item, apiKey: '', hasKey: item.hasKey || Boolean(key) })) }); setMessage('Model settings saved.') }
  }
  const selectProvider = async (id: string) => {
    const next = { ...settings, activeProvider: id }
    await window.api.saveSettings(next)
    setSettings(next)
  }
  const savePricingTable = async () => {
    try {
      const table = normalizePricingTable(JSON.parse(pricingText))
      const next = { ...settings, pricingTable: table }
      const result = await window.api.saveSettings(next)
      if ('error' in result) { setPricingMessage(result.error); return }
      setSettings(next)
      setPricingText(JSON.stringify(table, null, 2))
      setPricingMessage('Local pricing table saved. All values are estimates.')
    } catch {
      setPricingMessage('Pricing table must be valid JSON with inputPerMillion and outputPerMillion numbers.')
    }
  }
  const toggleModelCompare = async (enabled: boolean) => {
    const previous = settings
    const next = { ...settings, modelCompareEnabled: enabled }
    setSettings(next)
    try {
      const result = await window.api.saveSettings(next)
      if (result && 'error' in result) { setSettings(previous); setMessage(result.error); return }
      setMessage(enabled ? 'Model compare enabled.' : 'Model compare disabled.')
    } catch {
      setSettings(previous)
      setMessage('Could not save the model compare setting.')
    }
  }
  return <div className="pit-settings-models-native">
    <header><h2>Models</h2><p>Providers, default model, secure API keys, and local Ollama models.</p></header>
    <section className="pit-settings-group" aria-label="Model policy"><h3>Model policy</h3><div className="pit-settings-card"><div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Default provider</strong><span>Provider used when a new agent starts.</span></div><div className="pit-settings-control"><span>{settings.providers.find((p) => p.id === settings.activeProvider)?.name || 'None'}</span></div></div><div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Ollama</strong><span>Local OpenAI-compatible models remain opt-in and run on localhost.</span></div><div className="pit-settings-control"><span>{settings.providers.some((p) => p.id === 'ollama') ? 'Available below' : 'Not configured'}</span></div></div><div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Model compare</strong><span>Compare answers from 2-3 models side by side in the chat composer. Off by default. Remote models ask before any request is sent.</span></div><div className="pit-settings-control"><input type="checkbox" aria-label="Model compare" checked={settings.modelCompareEnabled === true} onChange={(event) => { void toggleModelCompare(event.target.checked) }} /></div></div></div></section>
    {settings.providers.map((provider) => <ModelCard key={provider.id} provider={provider} active={provider.id === settings.activeProvider} onSelect={() => { void selectProvider(provider.id) }} onSave={saveProvider} />)}
    <section className="pit-settings-group" aria-label="Ollama models"><h3>Ollama models</h3><div className="pit-settings-card"><div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Local Ollama</strong><span>The saved placeholder key only records the local provider. Install the Ollama runtime separately, start it, and download the selected model; saving this entry does not test the server or model.</span></div><div className="pit-settings-control"><button onClick={async () => { const result = await window.api.ollamaModels(); setInstalledModels('models' in result ? result.models : []) }}>Detect installed models</button></div></div>{installedModels.map((model) => <div className="pit-settings-row" key={model}><div className="pit-settings-row-copy"><strong>{model}</strong></div></div>)}<div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Suggested small model</strong><span>Pull {SMALL_OLLAMA_MODEL} ({SMALL_OLLAMA_SIZE}) only after explicit consent.</span></div><div className="pit-settings-control pit-settings-stack"><label><input type="checkbox" aria-label="I agree to download" checked={pullConsent} onChange={(event) => setPullConsent(event.target.checked)} /> I agree to download</label><button disabled={!pullConsent || pulling} onClick={async () => { setPulling(true); const result = await window.api.ollamaPullSmallModel({ consent: pullConsent, model: SMALL_OLLAMA_MODEL }); setPulling(false); if ('error' in result) setPricingMessage(result.error); else setInstalledModels((current) => Array.from(new Set([...current, SMALL_OLLAMA_MODEL]))) }}>{pulling ? 'Downloading…' : `Pull small model (${SMALL_OLLAMA_SIZE})`}</button></div></div></div></section>
    <section className="pit-settings-group" aria-label="Local pricing table"><h3>Local pricing table</h3><div className="pit-settings-card"><div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Token and cost estimates</strong><span>Local estimates only; no pricing service or network call is used.</span></div><div className="pit-settings-control pit-settings-stack"><textarea className="input" aria-label="Local pricing table" value={pricingText} onChange={(event) => setPricingText(event.target.value)} rows={7} style={{ width: '100%', fontFamily: 'monospace', fontSize: 11, resize: 'vertical' }} /><button onClick={() => { void savePricingTable() }}>Save local pricing</button>{pricingMessage && <div role="status">{pricingMessage}</div>}</div></div></div></section>
    <section className="pit-settings-group" aria-label="Local models"><h3>Local models</h3><div className="pit-settings-card">
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Enable built-in local models</strong><span>Runs GGUF files inside PIT Agent with no Ollama, LM Studio or Python. Off by default.</span></div><div className="pit-settings-control"><label htmlFor="enable-built-in-local-models"><span className="sr-only">Enable built-in local models</span><input id="enable-built-in-local-models" aria-label="Enable built-in local models" type="checkbox" checked={local.enabled === true} onChange={(event) => { void saveLocal({ enabled: event.target.checked }) }} /></label></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Hardware fit</strong><span>{bytes(local.hardware?.freeRamBytes)} free of {bytes(local.hardware?.totalRamBytes)} RAM · {local.hardware?.cpuCores || '—'} CPU cores · {bytes(local.hardware?.freeDiskBytes)} free disk · GPU/VRAM unknown unless detected.</span></div><div className="pit-settings-control"><span>{local.enabled ? 'Ready' : 'Disabled'}</span></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Runtime settings</strong><span>Context size, CPU threads and idle auto-unload.</span></div><div className="pit-settings-control pit-settings-stack"><input aria-label="Local context size" type="number" min="512" value={local.settings?.contextSize || 4096} onChange={(event) => { void saveLocal({ contextSize: Number(event.target.value) }) }} /><input aria-label="Local threads" type="number" min="1" value={local.settings?.threads || 1} onChange={(event) => { void saveLocal({ threads: Number(event.target.value) }) }} /><input aria-label="Idle auto-unload minutes" type="number" min="0" value={local.settings?.idleUnloadMinutes || 0} onChange={(event) => { void saveLocal({ idleUnloadMinutes: Number(event.target.value) }) }} /></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Add model file…</strong><span>GGUF only; choose copy into userData/models or reference the original. Magic header, size and disk checks are enforced.</span></div><div className="pit-settings-control"><button disabled={!local.enabled} onClick={() => { void addLocalFile() }}>Add model file…</button></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Download from Hugging Face</strong><span>Only HTTPS huggingface.co or its CDN is allowed. Downloads are resumable and checksum-verified when metadata provides one.</span></div><div className="pit-settings-control pit-settings-stack"><input aria-label="Hugging Face repository" placeholder="owner/repository or URL" value={hfRepo} onChange={(event) => setHfRepo(event.target.value)} /><button disabled={!local.enabled || !hfRepo.trim()} onClick={async () => { try { setHfFiles(await window.api.localModelsListHf(hfRepo.trim())) } catch (error) { setMessage(formatHuggingFaceListError(error)) } }}>List GGUF files</button></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Hugging Face token (optional)</strong><span>Stored only through OS-backed encrypted storage and never shown or logged.</span></div><div className="pit-settings-control pit-settings-stack"><input aria-label="Hugging Face token" type="password" value={hfToken} placeholder="Not configured" onChange={(event) => setHfToken(event.target.value)} /><button onClick={async () => { await window.api.localModelsSetHfToken?.(hfToken); setHfToken(''); setMessage('Hugging Face token stored securely.') }}>Save token</button><button onClick={async () => { await window.api.localModelsClearHfToken?.(); setHfToken(''); setMessage('Hugging Face token removed.') }}>Clear</button></div></div>
    </div></section>
    {!!local.recommendations?.length && <section className="pit-settings-group" aria-label="Recommended for your PC"><h3>Recommended for your PC</h3><div className="pit-settings-card">{local.recommendations.map((model: any) => <div className="pit-settings-row" key={model.id}><div className="pit-settings-row-copy"><strong>{model.name}</strong><span>{bytes(model.sizeBytes)} · {fitLabel(model.fit)}</span></div><div className="pit-settings-control"><button disabled={!local.enabled} onClick={() => { const curated = model.id?.startsWith('curated-') ? Number(model.id.slice('curated-'.length)) : -1; const repo = curated >= 0 ? ['nomic-ai/nomic-embed-text-v1.5-GGUF', 'Qwen/Qwen2.5-0.5B-Instruct-GGUF', 'Qwen/Qwen2.5-1.5B-Instruct-GGUF', 'bartowski/Llama-3.2-1B-Instruct-GGUF', 'bartowski/Llama-3.2-3B-Instruct-GGUF'][curated] : ''; setHfRepo(repo || model.repo || model.name); setMessage(`Use Hugging Face repo ${repo || model.repo || model.name} to download this recommendation.`) }}>Choose</button></div></div>)}</div></section>}
    {!!hfFiles.length && <section className="pit-settings-group" aria-label="Hugging Face GGUF files"><h3>Hugging Face files</h3><div className="pit-settings-card">{hfFiles.map((file: any) => { const fit = fileFit(file); return <div className="pit-settings-row" key={file.url}><div className="pit-settings-row-copy"><strong>{file.name}</strong><span>{file.sizeBytes ? `${bytes(file.sizeBytes)} · ${fitLabel(fit?.fit || '')}` : 'Size unknown · a warning is required before download'}</span></div><div className="pit-settings-control"><button disabled={Boolean(download)} onClick={() => { void beginDownload(file) }}>{fit?.fit === 'too-heavy' ? 'Review warning' : 'Download'}</button></div></div> })}{downloadCandidate && <div className="pit-settings-row" role="alert"><div className="pit-settings-row-copy"><strong>{downloadCandidate.fit === 'too-heavy' ? 'Heavy model warning' : 'Model size unknown'}</strong><span>{downloadCandidate.fit === 'too-heavy' ? `Estimated memory need: ${bytes(downloadCandidate.need)}. Cancel is the safe default; this may freeze the app.` : 'Hugging Face did not provide a reliable size. Continue only after reviewing the download risk.'}</span><label><input aria-label="I understand download risk" type="checkbox" checked={downloadUnderstood} onChange={(event) => setDownloadUnderstood(event.target.checked)} /> I understand</label></div><div className="pit-settings-control"><button onClick={() => setDownloadCandidate(null)}>Cancel</button><button disabled={!downloadUnderstood} onClick={() => { void confirmDownload() }}>Download anyway</button></div></div>}{download && <div className="pit-settings-row" role="status"><div className="pit-settings-row-copy"><strong>Downloading model</strong><span>{download.error || `${bytes(download.bytes)} of ${bytes(download.total)}`}</span>{!download.error && <progress aria-label="Local model download progress" max={download.total || 1} value={download.bytes} />}</div><div className="pit-settings-control"><button onClick={async () => { await window.api.localModelsCancel?.(download.id); setDownload(null); setMessage('Download cancelled.') }}>Cancel</button></div></div>}</div></section>}
    {!!local.models?.length && <section className="pit-settings-group" aria-label="Installed local models"><h3>Installed models</h3><div className="pit-settings-card">{local.models.some((model: any) => model.fit === 'too-heavy') && <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Heavy model override</strong><span>Loading a heavy model may freeze the app. Cancel is the default; tick this only to enable “Load anyway”.</span></div><div className="pit-settings-control"><label><input aria-label="I understand heavy model risk" type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} /> I understand</label></div></div>}{local.models.map((model: any) => <div className="pit-settings-row" key={model.id}><div className="pit-settings-row-copy"><strong>{model.name}</strong><span>{bytes(model.sizeBytes)} · {fitLabel(model.fit)}{model.loaded ? ' · Loaded' : ''}</span></div><div className="pit-settings-control"><button disabled={!local.enabled} onClick={() => { void loadLocal(model) }}>Load</button><button onClick={() => { void window.api.localModelsUnload?.().then(refreshLocal) }}>Unload</button><button onClick={() => { void deleteLocal(model) }}>Delete</button></div></div>)}</div></section>}
    {message && <p className="pit-settings-message" role="status">{message}</p>}
  </div>
}
