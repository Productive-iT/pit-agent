import { useCallback, useEffect, useState } from 'react'
import { APP_VERSION, LICENSE_URL, REPO_URL } from '../lib/brand'
import { SETTINGS_GUIDE } from '../lib/settingsNavigation'

type DiagnosticsPayload = Awaited<ReturnType<typeof window.api.readDiagnostics>>
const topics = [
  ['Getting started', 'Choose a repository, pick a model, and send your first prompt. Everything runs locally unless you enable a provider.'],
  ['Keyboard shortcuts', 'Ctrl+K opens the command palette. With Edit selection with AI on and the editor focused, Ctrl+K opens the selection edit bar. Ctrl+Shift+/ opens this help and keyboard shortcut reference.'],
  ['Settings guide', 'Use the generated settings reference below to find every setting without leaving the app.'],
  ['MCP setup', 'Open Settings → MCP to add, enable, test, and inspect a redacted MCP server.'],
  ['Approvals and safety', 'Tools & Approvals controls run mode, allowlists, never-run commands, deletion protection, and workspace boundaries.'],
  ['Updates', 'Installed builds check https://productiveit.in/downloads/pit-agent/ by default (override with VD_AGENT_UPDATE_URL). Use Settings → Updates to check and restart after download.'],
  ['Troubleshooting', 'Refresh diagnostics and copy the redacted report for support. No telemetry or tracking is used.'],
  ['Report an issue', `Use the repository issue tracker: ${REPO_URL}/issues`],
  ['About', `PIT Agent ${APP_VERSION} · licence and update status are available in Settings → Help/Docs.`],
] as const

export default function HelpPanel() {
  const [tab, setTab] = useState<'guide' | 'shortcuts' | 'diagnostics'>('guide')
  const [payload, setPayload] = useState<DiagnosticsPayload | null>(null)
  const [message, setMessage] = useState('')
  const loadDiagnostics = useCallback(async () => { try { setPayload(await window.api.readDiagnostics()); setMessage('') } catch (error: any) { setMessage(`Diagnostics unavailable: ${error?.message || String(error)}`) } }, [])
  useEffect(() => {
    let cancelled = false
    void window.api.readDiagnostics().then((next) => { if (!cancelled) { setPayload(next); setMessage('') } }).catch((error: any) => { if (!cancelled) setMessage(`Diagnostics unavailable: ${error?.message || String(error)}`) })
    return () => { cancelled = true }
  }, [])
  const copyDiagnostics = async () => { if (!payload) return; const result = await window.api.copyDiagnostics(payload.reportText); setMessage(result.success ? 'Diagnostics copied to the clipboard.' : result.error || 'Copy failed.') }
  const lines = (payload?.lines || []).slice(-200)
  return <section className="vd-help-page" aria-label="Help">
    <header className="vd-help-header"><div><h1>Help &amp; Docs</h1><p>Offline guidance, settings reference, and redacted diagnostics.</p></div><button className="btn" onClick={() => void loadDiagnostics()}>Refresh diagnostics</button></header>
    <nav className="vd-help-tabs" aria-label="Help sections"><button className={tab === 'guide' ? 'active' : ''} onClick={() => setTab('guide')}>Getting started</button><button className={tab === 'shortcuts' ? 'active' : ''} onClick={() => setTab('shortcuts')}>Keyboard shortcuts</button><button className={tab === 'diagnostics' ? 'active' : ''} onClick={() => setTab('diagnostics')}>Troubleshooting</button></nav>
    {tab === 'guide' && <><div className="vd-help-grid">{topics.map(([title, description]) => <article className="vd-help-card" key={title}><h2>{title}</h2><p>{description}</p>{title === 'About' && <a href={LICENSE_URL} target="_blank" rel="noreferrer">View licence</a>}</article>)}</div><section className="vd-help-settings"><h2>Settings guide</h2><p>Generated from the settings definition inventory; one line per settings page or feature.</p>{SETTINGS_GUIDE.map((item) => <div className="vd-help-setting-row" key={item.title}><strong>{item.title}</strong><span>{item.description}</span></div>)}</section><section className="vd-help-settings"><h2>Diagnostics</h2><button className="btn btn-primary" disabled={!payload} onClick={() => void copyDiagnostics()}>Copy diagnostics</button><pre aria-label="Diagnostics log">{lines.length ? lines.join('\n') : 'No diagnostic events recorded.'}</pre>{payload?.report.settings && <pre>{JSON.stringify(payload.report.settings)}</pre>}{message && <div role="status">{message}</div>}</section></>}
    {tab === 'shortcuts' && <section className="vd-help-settings"><h2>Keyboard shortcuts</h2>{[['Ctrl+K','Command palette'],['Ctrl+K (editor)','Edit selection with AI (when enabled)'],['Ctrl+Shift+/','Help and shortcuts'],['Ctrl+,','Settings'],['Ctrl+N','New Agent'],['Ctrl+O','Open Folder'],['Ctrl+J','Terminal'],['Ctrl+E','Changes'],['Ctrl+G','Files']].map(([key, label]) => <div className="vd-help-setting-row" key={key}><kbd>{key}</kbd><span>{label}</span></div>)}</section>}
    {tab === 'diagnostics' && <section className="vd-help-settings"><h2>Troubleshooting</h2><p>Diagnostics are local and redacted; credentials, headers, cookies, and provider keys are excluded.</p><button className="btn btn-primary" disabled={!payload} onClick={() => void copyDiagnostics()}>Copy diagnostics</button><pre aria-label="Diagnostics log">{lines.length ? lines.join('\n') : 'No diagnostic events recorded.'}</pre>{message && <div role="status">{message}</div>}</section>}
  </section>
}
