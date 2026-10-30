import { useState } from 'react'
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

export default function ModelsNativePage() {
  const { settings, setSettings } = useStore()
  const [message, setMessage] = useState('')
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
    {message && <p className="pit-settings-message" role="status">{message}</p>}
  </div>
}
