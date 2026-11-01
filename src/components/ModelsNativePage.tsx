import { useEffect, useState } from 'react'
import { useStore } from '../store'
import type { ProviderConfig } from '../types'
import { getProviderCategory } from '../lib/providers'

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
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>{local ? 'Local connection' : 'API key'}</strong><span>{local ? 'Credentials stay on this machine.' : 'Stored in the OS credential store and never shown.'}</span></div><div className="pit-settings-control">{local ? <span>OS local</span> : <input aria-label={`${provider.name} API key`} type="password" value={key} placeholder={provider.hasKey ? 'Stored securely' : 'Not configured'} onChange={(event) => setKey(event.target.value)} />}</div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Save provider</strong><span>Persist model and endpoint; a typed key is passed to secure storage.</span></div><div className="pit-settings-control"><button onClick={() => { void onSave({ ...provider, model, baseUrl }, key) }}>Save</button></div></div>
    </div>
  </section>
}

function bytes(value: number): string { if (!value) return 'Unknown size'; const units = ['B', 'KB', 'MB', 'GB']; let n = value; let i = 0; while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1 }; return `${n.toFixed(i ? 1 : 0)} ${units[i]}` }

function fitLabel(fit: string): string { return fit === 'recommended' ? 'Recommended' : fit === 'possible' ? 'Possible / slow' : 'Too heavy' }

export default function ModelsNativePage() {
  const { settings, setSettings } = useStore()
  const [message, setMessage] = useState('')
  const [local, setLocal] = useState<any>({ enabled: false, models: [], recommendations: [], settings: { contextSize: 4096, threads: 4, idleUnloadMinutes: 15 }, hardware: {} })
  const [hfRepo, setHfRepo] = useState('')
  const [hfFiles, setHfFiles] = useState<any[]>([])
  const [hfToken, setHfToken] = useState('')
  const [understood, setUnderstood] = useState(false)
  useEffect(() => { void window.api.localModelsStatus?.().then(setLocal).catch(() => {}) }, [])
  const refreshLocal = async () => { const next = await window.api.localModelsStatus?.(); if (next) setLocal(next) }
  const saveLocal = async (patch: any) => { const result = await window.api.localModelsSaveSettings?.(patch); if (result && 'error' in result) setMessage(result.error); else await refreshLocal() }
  const addLocalFile = async () => { const picked = await window.api.localModelsPickFile?.(); if (!picked?.path) return; const mode = window.confirm('Copy the model into PIT Agent user data? Cancel uses the original file in place.'); const result = await window.api.localModelsAddFile?.(picked.path, mode ? 'copy' : 'reference'); if (result?.error) setMessage(result.error); else { setMessage('GGUF model added.'); await refreshLocal() } }
  const loadLocal = async (model: any) => { setUnderstood(false); const heavy = model.fit === 'too-heavy'; if (heavy && !window.confirm(`This model needs about ${bytes(model.estimatedNeedBytes)}. Cancel is the default. Continue only if you understand the freeze risk.`)) return; if (heavy && !understood) { setMessage('Tick “I understand” before loading a heavy model.'); return } const result = await window.api.localModelsLoad?.(model.id, heavy); if (result?.error) setMessage(result.error); else { setMessage('Local model loaded.'); await refreshLocal() } }
  const deleteLocal = async (model: any) => { if (!window.confirm(`Delete ${model.name}? This cannot be undone.`)) return; const result = await window.api.localModelsDelete?.(model.id, true); if (result?.error) setMessage(result.error); else await refreshLocal() }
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
  return <div className="pit-settings-models-native">
    <header><h2>Models</h2><p>Providers, default model, secure API keys, and local Ollama models.</p></header>
    <section className="pit-settings-group" aria-label="Model policy"><h3>Model policy</h3><div className="pit-settings-card"><div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Default provider</strong><span>Provider used when a new agent starts.</span></div><div className="pit-settings-control"><span>{settings.providers.find((p) => p.id === settings.activeProvider)?.name || 'None'}</span></div></div><div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Ollama</strong><span>Local OpenAI-compatible models remain opt-in and run on localhost.</span></div><div className="pit-settings-control"><span>{settings.providers.some((p) => p.id === 'ollama') ? 'Available below' : 'Not configured'}</span></div></div></div></section>
    {settings.providers.map((provider) => <ModelCard key={provider.id} provider={provider} active={provider.id === settings.activeProvider} onSelect={() => { void selectProvider(provider.id) }} onSave={saveProvider} />)}
    <section className="pit-settings-group" aria-label="Local models"><h3>Local models</h3><div className="pit-settings-card">
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Enable built-in local models</strong><span>Runs GGUF files inside PIT Agent with no Ollama, LM Studio or Python. Off by default.</span></div><div className="pit-settings-control"><input aria-label="Enable built-in local models" type="checkbox" checked={local.enabled === true} onChange={(event) => { void saveLocal({ enabled: event.target.checked }) }} /></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Hardware fit</strong><span>{bytes(local.hardware?.freeRamBytes)} free of {bytes(local.hardware?.totalRamBytes)} RAM · {local.hardware?.cpuCores || '—'} CPU cores · {bytes(local.hardware?.freeDiskBytes)} free disk · GPU/VRAM unknown unless detected.</span></div><div className="pit-settings-control"><span>{local.enabled ? 'Ready' : 'Disabled'}</span></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Runtime settings</strong><span>Context size, CPU threads and idle auto-unload.</span></div><div className="pit-settings-control pit-settings-stack"><input aria-label="Local context size" type="number" min="512" value={local.settings?.contextSize || 4096} onChange={(event) => { void saveLocal({ contextSize: Number(event.target.value) }) }} /><input aria-label="Local threads" type="number" min="1" value={local.settings?.threads || 1} onChange={(event) => { void saveLocal({ threads: Number(event.target.value) }) }} /><input aria-label="Idle auto-unload minutes" type="number" min="0" value={local.settings?.idleUnloadMinutes || 0} onChange={(event) => { void saveLocal({ idleUnloadMinutes: Number(event.target.value) }) }} /></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Add model file…</strong><span>GGUF only; choose copy into userData/models or reference the original. Magic header, size and disk checks are enforced.</span></div><div className="pit-settings-control"><button disabled={!local.enabled} onClick={() => { void addLocalFile() }}>Add model file…</button></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Download from Hugging Face</strong><span>Only HTTPS huggingface.co or its CDN is allowed. Downloads are resumable and checksum-verified when metadata provides one.</span></div><div className="pit-settings-control pit-settings-stack"><input aria-label="Hugging Face repository" placeholder="owner/repository or URL" value={hfRepo} onChange={(event) => setHfRepo(event.target.value)} /><button disabled={!local.enabled || !hfRepo.trim()} onClick={async () => { try { setHfFiles(await window.api.localModelsListHf(hfRepo.trim())) } catch (error) { setMessage(error instanceof Error ? error.message : 'Hugging Face listing failed.') } }}>List GGUF files</button></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Hugging Face token (optional)</strong><span>Stored only through OS-backed encrypted storage and never shown or logged.</span></div><div className="pit-settings-control pit-settings-stack"><input aria-label="Hugging Face token" type="password" value={hfToken} placeholder="Not configured" onChange={(event) => setHfToken(event.target.value)} /><button onClick={async () => { await window.api.localModelsSetHfToken?.(hfToken); setHfToken(''); setMessage('Hugging Face token stored securely.') }}>Save token</button><button onClick={async () => { await window.api.localModelsClearHfToken?.(); setHfToken(''); setMessage('Hugging Face token removed.') }}>Clear</button></div></div>
    </div></section>
    {!!local.recommendations?.length && <section className="pit-settings-group" aria-label="Recommended for your PC"><h3>Recommended for your PC</h3><div className="pit-settings-card">{local.recommendations.map((model: any) => <div className="pit-settings-row" key={model.id}><div className="pit-settings-row-copy"><strong>{model.name}</strong><span>{bytes(model.sizeBytes)} · {fitLabel(model.fit)}</span></div><div className="pit-settings-control"><button disabled={!local.enabled} onClick={() => { setHfRepo(model.name); setMessage(`Use Hugging Face repo ${model.name} to download this recommendation.`) }}>Choose</button></div></div>)}</div></section>}
    {!!hfFiles.length && <section className="pit-settings-group" aria-label="Hugging Face GGUF files"><h3>Hugging Face files</h3><div className="pit-settings-card">{hfFiles.map((file: any) => <div className="pit-settings-row" key={file.url}><div className="pit-settings-row-copy"><strong>{file.name}</strong><span>{bytes(file.sizeBytes)} · fit is calculated after download</span></div><div className="pit-settings-control"><button onClick={async () => { if (!window.confirm(`Download ${file.name}? This is an approved network and disk operation.`)) return; const result = await window.api.localModelsDownload({ ...file, approved: true }); if (result?.error) setMessage(result.error); else await refreshLocal() }}>Download</button></div></div>)}</div></section>}
    {!!local.models?.length && <section className="pit-settings-group" aria-label="Installed local models"><h3>Installed models</h3><div className="pit-settings-card">{local.models.some((model: any) => model.fit === 'too-heavy') && <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Heavy model override</strong><span>Loading a heavy model may freeze the app. Cancel is the default; tick this only to enable “Load anyway”.</span></div><div className="pit-settings-control"><label><input aria-label="I understand heavy model risk" type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} /> I understand</label></div></div>}{local.models.map((model: any) => <div className="pit-settings-row" key={model.id}><div className="pit-settings-row-copy"><strong>{model.name}</strong><span>{bytes(model.sizeBytes)} · {fitLabel(model.fit)}{model.loaded ? ' · Loaded' : ''}</span></div><div className="pit-settings-control"><button disabled={!local.enabled} onClick={() => { void loadLocal(model) }}>Load</button><button onClick={() => { void window.api.localModelsUnload?.().then(refreshLocal) }}>Unload</button><button onClick={() => { void deleteLocal(model) }}>Delete</button></div></div>)}</div></section>}
    {message && <p className="pit-settings-message" role="status">{message}</p>}
  </div>
}
