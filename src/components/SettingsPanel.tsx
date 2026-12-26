/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useStore } from '../store'
import type { McpServerConfig, Persona, RepoMcpConfigStatus, Settings, TeamPreset, TeamTokenBudget } from '../types'
import { APP_NAME, APP_VERSION, AUTHOR_URL, COPYRIGHT, LICENSE_URL, REPO_URL, supportDonateHref } from '../lib/brand'
import { DATA_TOOL_SETTINGS } from '../lib/dataToolSettings'
import { normalizeMcpServer, normalizeMcpSettings } from '../lib/mcpSettings'
import { buildAgentSystemPrompt, lastUserMessageContent, loadMemoryNotes } from '../lib/agentPrompt'
import { MAX_PERSONAS, MAX_PERSONA_INSTRUCTIONS_CHARS, MAX_PERSONA_NAME_CHARS, PERSONA_OFF_ID, normalizePersonaSettings, personaOverrideWarnings, resolveChatPersona, workspacePersonaKey } from '../lib/personas'
import { SETTINGS_PAGES, searchSettings, type SettingsPage, type SettingsSearchItem } from '../lib/settingsNavigation'
import { THEME_DESCRIPTIONS, THEME_LABELS, THEME_PREFERENCES, normalizeThemePreference } from '../lib/theme'
import { TEAM_PRESET_LABELS } from '../lib/multiAgent'
import { mergeImportedSettings, withoutApiKeys } from '../lib/providers'
import { maskProviderForRenderer } from '../lib/providerKeys'
import ModelsNativePage from './ModelsNativePage'
import { CONNECTOR_CATALOG } from '../lib/connectorsCatalog'
import { SEMANTIC_INDEX_DEFAULT_MAX_MB, clampSemanticIndexMaxMb, semanticIndexStatusText, type SemanticIndexStatus } from '../lib/semanticIndexSettings'
import { MENTION_BUDGET_DEFAULT_TOKENS, clampMentionBudgetTokens } from '../lib/contextMentions'
import './settingsPanel.css'

type Row = SettingsSearchItem & { control: ReactNode; group: string }

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <section className="pit-settings-group" aria-label={title}>
    <h3>{title}</h3>
    <div className="pit-settings-card">{children}</div>
  </section>
}

function SettingRow({ row }: { row: Row }) {
  return <div className="pit-settings-row">
    <div className="pit-settings-row-copy"><strong>{row.title}</strong><span>{row.description}</span></div>
    <div className="pit-settings-control">{row.control}</div>
  </div>
}

export default function SettingsPanel() {
  const { settings, setSettings, workspacePath, projectMemory, workspaceRules, setProjectMemory, setWorkspacePath, setCurrentDirectory, setActivePanel, selectedFile, fileContent, openFiles, allFiles, fileEditHistory, projectNotes, pinnedSummary, latestCheckpoint, lastVerification, tasks, toolExecutions, chatPersonaId, setChatPersona, planMode, messages } = useStore()
  const [page, setPage] = useState<SettingsPage>('General')
  const [query, setQuery] = useState('')
  const [message, setMessage] = useState('')
  const [mcpDraft, setMcpDraft] = useState({ name: '', transport: 'stdio' as 'stdio' | 'http' | 'sse', command: '', args: '', url: '' })
  const [mcpEditing, setMcpEditing] = useState<string | null>(null)
  const [personaDraft, setPersonaDraft] = useState({ id: '', name: '', instructions: '' })
  const [mcpOutput, setMcpOutput] = useState<Record<string, string>>({})
  const [mcpErrors, setMcpErrors] = useState<Record<string, string>>({})
  const [repoMcp, setRepoMcp] = useState<RepoMcpConfigStatus | null>(null)
  const [repoMcpMessage, setRepoMcpMessage] = useState('')
  const [auditEvents, setAuditEvents] = useState<Array<{ action: string; outcome: string; tool?: string; timestamp: string }>>([])
  const [updateStatus, setUpdateStatus] = useState<Awaited<ReturnType<typeof window.api.updateStatus>> | null>(null)
  const [connectorMessage, setConnectorMessage] = useState('')
  const [connectorUrls, setConnectorUrls] = useState<Record<string, string>>({})
  const [connectingConnector, setConnectingConnector] = useState<string | null>(null)
  const [terminalSandboxInfo, setTerminalSandboxInfo] = useState<{ detected: { backend: string; available: boolean; isolated: boolean }; available: string[]; image: { name: string; present: boolean } } | null>(null)
  const [scheduledState, setScheduledState] = useState<any>({ config: { enabled: false, maxRunsPerHour: 10 }, tasks: [] })
  const [scheduledDraft, setScheduledDraft] = useState<any>({ name: '', frequency: 'daily', hours: 4, prompt: '', enabled: true })
  const [scheduledEditing, setScheduledEditing] = useState<string | null>(null)
  const [globalNotes, setGlobalNotes] = useState('')
  const [memoryEntries, setMemoryEntries] = useState<Array<{ id: string; scope: 'global' | 'workspace'; workspace?: string; content: string; updatedAt: number }>>([])
  const [previewMemoryNotes, setPreviewMemoryNotes] = useState('')
  const [memoryDraft, setMemoryDraft] = useState('')
  const [memoryScope, setMemoryScope] = useState<'global' | 'workspace'>('workspace')
  const [semanticStatus, setSemanticStatus] = useState<{ available: boolean; modelId?: string; notice?: string }>({ available: false })
  const [semanticIndex, setSemanticIndex] = useState<SemanticIndexStatus>({ state: 'off', root: '', files: 0, maxMb: SEMANTIC_INDEX_DEFAULT_MAX_MB })
  const [semanticMaxDraft, setSemanticMaxDraft] = useState(String(settings.semanticIndexMaxMb ?? SEMANTIC_INDEX_DEFAULT_MAX_MB))
  const [mentionBudgetDraft, setMentionBudgetDraft] = useState(String(settings.mentionBudgetTokens ?? MENTION_BUDGET_DEFAULT_TOKENS))
  const [localModelState, setLocalModelState] = useState<{ models?: Array<{ id: string; name: string }> }>({})
  const advancedSettingsRequested = useStore((state) => state.advancedSettingsRequested)
  const requestAdvancedSettings = useStore((state) => state.requestAdvancedSettings)
  const settingsPageRequested = useStore((state) => state.settingsPageRequested)
  const requestSettingsPage = useStore((state) => state.requestSettingsPage)

  useEffect(() => {
    if (advancedSettingsRequested) { setPage('Beta'); requestAdvancedSettings(false) }
  }, [advancedSettingsRequested, requestAdvancedSettings])
  useEffect(() => {
    if (settingsPageRequested && SETTINGS_PAGES.includes(settingsPageRequested as SettingsPage)) {
      setPage(settingsPageRequested as SettingsPage)
      requestSettingsPage(null)
    }
  }, [requestSettingsPage, settingsPageRequested])
  useEffect(() => {
    void window.api.readAuditLog().then((events) => setAuditEvents(Array.isArray(events) ? events.slice(-20).reverse() : []))
    void window.api.updateStatus().then(setUpdateStatus)
    return window.api.onUpdateStatus(setUpdateStatus)
  }, [])
  useEffect(() => { if (page === 'Scheduled Tasks') void window.api.scheduledTasksList().then(setScheduledState).catch(() => {}) }, [page])
  useEffect(() => {
    let cancelled = false
    try {
      void Promise.resolve(window.api.terminalSandboxInfo?.()).then((info) => { if (!cancelled && info) setTerminalSandboxInfo(info) }).catch(() => {})
    } catch { /* mocks without sandbox info */ }
    return () => { cancelled = true }
  }, [])
  useEffect(() => {
    const cleanup = window.api.onSemanticIndexStatus?.((status) => setSemanticIndex(status))
    return () => { cleanup?.() }
  }, [])
  useEffect(() => {
    if (page !== 'Context & Rules') return
    void window.api.semanticIndexStatus?.().then(setSemanticIndex).catch(() => {})
  }, [page, workspacePath, settings.semanticIndexEnabled, settings.semanticIndexMaxMb])
  useEffect(() => { setSemanticMaxDraft(String(settings.semanticIndexMaxMb ?? SEMANTIC_INDEX_DEFAULT_MAX_MB)) }, [settings.semanticIndexMaxMb])
  useEffect(() => { setMentionBudgetDraft(String(settings.mentionBudgetTokens ?? MENTION_BUDGET_DEFAULT_TOKENS)) }, [settings.mentionBudgetTokens])
  useEffect(() => { if (settings.memoryEnabled === true) void window.api.globalNotesLoad().then((notes) => setGlobalNotes(notes.content)).catch(() => {}) }, [settings.memoryEnabled])
  useEffect(() => { if (page === 'Memory') { void window.api.memoryList(undefined, workspacePath).then(setMemoryEntries).catch(() => {}); void window.api.memorySemanticStatus().then(setSemanticStatus).catch(() => setSemanticStatus({ available: false })); void window.api.localModelsStatus().then(setLocalModelState).catch(() => setLocalModelState({})) } }, [page, workspacePath])
  const lastUserContent = lastUserMessageContent(messages)
  useEffect(() => {
    if (page !== 'Context & Rules' || settings.memoryEnabled !== true) { setPreviewMemoryNotes(''); return }
    let cancelled = false
    loadMemoryNotes(settings.memoryEnabled, lastUserContent, workspacePath)
      .then((notes) => { if (!cancelled) setPreviewMemoryNotes(notes) })
      .catch(() => { if (!cancelled) setPreviewMemoryNotes('') })
    return () => { cancelled = true }
  }, [page, settings.memoryEnabled, lastUserContent, workspacePath])
  useEffect(() => {
    if (page !== 'MCP') return
    setRepoMcpMessage('')
    void window.api.repoMcpStatus().then((status) => {
      if ('error' in status && status.error) { setRepoMcp(null); setRepoMcpMessage(status.error); return }
      if ('error' in status) { setRepoMcp(null); setRepoMcpMessage('Could not load .agents/mcp.json.'); return }
      setRepoMcp(status)
    }).catch((error) => { setRepoMcp(null); setRepoMcpMessage(error instanceof Error ? error.message : 'Could not load .agents/mcp.json.') })
  }, [page, workspacePath])

  const save = async (change: Partial<Settings>) => {
    const next = { ...useStore.getState().settings, ...change }
    try {
      const result = await window.api.saveSettings(next)
      if ('error' in result) { setMessage(result.error); return false }
      setSettings(next)
      setMessage('Settings saved.')
      return true
    } catch { setMessage('Could not save settings.'); return false }
  }
  const { personas, activePersonaId, workspacePersonas } = normalizePersonaSettings(settings)
  const workspaceKey = workspacePersonaKey(workspacePath)
  const workspacePersonaId = workspaceKey ? workspacePersonas[workspaceKey] || '' : ''
  const saveWorkspacePersona = async (personaId: string) => {
    const key = workspaceKey
    if (!key) return
    const next = { ...workspacePersonas }
    if (personaId) next[key] = personaId
    else delete next[key]
    await save({ workspacePersonas: next })
  }
  const previewPersona = resolveChatPersona(settings, workspacePath, chatPersonaId)
  const draftWarnings = personaOverrideWarnings(personaDraft.instructions)
  const { systemPrompt: previewPrompt } = buildAgentSystemPrompt({
    workspacePath,
    selectedFile,
    fileContent,
    openFiles,
    workspaceFiles: allFiles,
    recentEdits: fileEditHistory,
    projectMemory,
    projectRules: workspaceRules,
    projectNotes,
    memoryNotes: previewMemoryNotes,
    messages,
    pinnedSummary,
    latestCheckpoint,
    lastVerification,
    tasks,
    toolExecutions,
    planMode,
    settings,
    persona: previewPersona,
  })
  const savePersonaDraft = async () => {
    const name = personaDraft.name.trim().slice(0, MAX_PERSONA_NAME_CHARS)
    const instructions = personaDraft.instructions.trim().slice(0, MAX_PERSONA_INSTRUCTIONS_CHARS)
    if (!name) { setMessage('Enter a persona name.'); return }
    if (!instructions) { setMessage('Enter persona instructions.'); return }
    const editing = personas.find((persona) => persona.id === personaDraft.id)
    if (!editing && personas.length >= MAX_PERSONAS) { setMessage(`You can keep up to ${MAX_PERSONAS} personas.`); return }
    const id = editing ? editing.id : `persona-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const nextPersona: Persona = { id, name, instructions }
    const nextPersonas = editing ? personas.map((persona) => persona.id === id ? nextPersona : persona) : [...personas, nextPersona]
    if (await save({ personas: nextPersonas })) setPersonaDraft({ id: '', name: '', instructions: '' })
  }
  const deletePersona = async (id: string) => {
    const nextWorkspacePersonas = Object.fromEntries(Object.entries(workspacePersonas).filter(([, personaId]) => personaId !== id))
    if (chatPersonaId === id) setChatPersona('')
    await save({ personas: personas.filter((persona) => persona.id !== id), activePersonaId: activePersonaId === id ? '' : activePersonaId, workspacePersonas: nextWorkspacePersonas })
    if (personaDraft.id === id) setPersonaDraft({ id: '', name: '', instructions: '' })
  }
  const connectorPage = !query && page === 'Connectors' ? <>
    <Card title="Curated connectors">
      {CONNECTOR_CATALOG.map((connector) => {
        const installed = settings.connectors?.installed?.includes(connector.id) === true
        const connected = settings.connectors?.connected?.includes(connector.id) === true
        return <div className="pit-settings-row" key={connector.id}>
          <div className="pit-settings-row-copy"><strong><span className="pit-connector-icon" aria-hidden="true">{connector.icon}</span> {connector.name} <small>{connector.verified ? 'Verified' : 'Unverified'}</small></strong><span>{connector.description} · {connector.authType === 'oauth2.1-pkce' ? 'OAuth 2.1 + PKCE' : 'No sign-in required'}</span><code>{connector.installCommand}</code></div>
          <div className="pit-settings-control"><button onClick={() => { void save({ connectors: { ...settings.connectors, enabled: true, installed: Array.from(new Set([...(settings.connectors?.installed || []), connector.id])) } }) }}>{installed ? 'Installed' : 'Install'}</button>{installed && <>{connector.id === 'microsoft365' && !connected && <><input aria-label="Microsoft 365 Azure app client ID" placeholder="Azure public client ID or PIT_M365_CLIENT_ID" value={settings.microsoft365ClientId || ''} onChange={(event) => { void save({ microsoft365ClientId: event.target.value.trim() }) }} /><input aria-label="Microsoft 365 tenant" placeholder="common or PIT_M365_TENANT" value={settings.microsoft365Tenant || 'common'} onChange={(event) => { void save({ microsoft365Tenant: event.target.value.trim() || 'common' }) }} />{!settings.microsoft365ClientId && <span role="status">Microsoft 365 stays off until you set an Azure public client ID (Settings or PIT_M365_CLIENT_ID).</span>}</>}{!connected && connector.authType === 'oauth2.1-pkce' && connector.id !== 'microsoft365' && <input aria-label={`${connector.name} MCP URL`} placeholder="MCP URL" value={connectorUrls[connector.id] || ''} onChange={(event) => setConnectorUrls((current) => ({ ...current, [connector.id]: event.target.value }))} />}{connectingConnector === connector.id ? <><span role="status">Connecting…</span><button onClick={async () => { await window.api.connectorCancel(connector.id); setConnectingConnector(null); setConnectorMessage('Cancelled') }}>Cancel</button></> : <button onClick={async () => { if (connected) { await window.api.connectorDisconnect(connector.id); await save({ connectors: { ...settings.connectors, enabled: true, installed: settings.connectors?.installed, connected: (settings.connectors?.connected || []).filter((id) => id !== connector.id) } }); return } setConnectingConnector(connector.id); const result = await window.api.connectorConnect(connector.id, connectorUrls[connector.id]); setConnectingConnector(null); if ('error' in result && result.error) setConnectorMessage(result.error === 'Cancelled' ? 'Cancelled' : result.error); else await save({ connectors: { ...settings.connectors, enabled: true, installed: settings.connectors?.installed, connected: Array.from(new Set([...(settings.connectors?.connected || []), connector.id])) } }) }}>{connected ? 'Disconnect' : 'Connect'}</button>}<button onClick={async () => { const result = await window.api.connectorTest(connector.id); setConnectorMessage('error' in result && result.error ? result.error : `${connector.name} test complete.`) }}>Test</button><button onClick={() => setConnectorMessage(`${connector.name}: sensitive output is redacted.`)}>Logs</button></>}</div>
        </div>
      })}
    </Card>
    <Card title="Add custom connector"><div className="pit-connector-custom"><input aria-label="Custom connector name" placeholder="Name" /><select aria-label="Custom connector transport"><option>stdio</option><option>HTTP</option><option>SSE</option></select><input aria-label="Custom connector URL" placeholder="https://127.0.0.1:port/mcp" /><button onClick={() => setConnectorMessage('Custom connector definitions are added to MCP settings after review.')}>Add custom</button></div></Card>
    {connectorMessage && <p className="pit-settings-message" role="status">{connectorMessage}</p>}
  </> : null
  const runScheduledNow = async (taskId: string) => {
    const result = await window.api.scheduledTaskRunNow(taskId)
    if (result?.detail) setConnectorMessage(result.detail)
    setScheduledState(await window.api.scheduledTasksList())
  }
  const scheduledPage = !query && page === 'Scheduled Tasks' ? <>
    {connectorMessage && <p className="pit-settings-message" role="status">{connectorMessage}</p>}
    <Card title="Scheduler controls"><div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Enable scheduled tasks</strong><span>Runs only while PIT Agent is open. Off by default.</span></div><div className="pit-settings-control"><input aria-label="Enable scheduled tasks" type="checkbox" checked={scheduledState.config.enabled === true} onChange={async (event) => setScheduledState({ ...scheduledState, config: await window.api.scheduledTasksConfig({ enabled: event.target.checked, maxRunsPerHour: scheduledState.config.maxRunsPerHour }) })} /></div></div><div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Rate cap</strong><span>Maximum scheduled runs per hour.</span></div><div className="pit-settings-control"><input aria-label="Scheduled task rate cap" type="number" min="1" max="100" value={scheduledState.config.maxRunsPerHour} onChange={async (event) => setScheduledState({ ...scheduledState, config: await window.api.scheduledTasksConfig({ enabled: scheduledState.config.enabled, maxRunsPerHour: Number(event.target.value) }) })} /></div></div></Card>
    <Card title={scheduledEditing ? 'Edit task' : 'Create task'}><div className="pit-connector-custom"><input aria-label="Scheduled task name" placeholder="Name" value={scheduledDraft.name} onChange={(event) => setScheduledDraft({ ...scheduledDraft, name: event.target.value })} /><select aria-label="Scheduled task frequency" value={scheduledDraft.frequency} onChange={(event) => setScheduledDraft({ ...scheduledDraft, frequency: event.target.value })}><option value="daily">Daily</option><option value="weekdays">Weekdays</option><option value="every-hours">Every N hours</option></select>{scheduledDraft.frequency === 'every-hours' && <input aria-label="Scheduled task hours" type="number" min="1" max="24" value={scheduledDraft.hours} onChange={(event) => setScheduledDraft({ ...scheduledDraft, hours: Number(event.target.value) })} />}<textarea aria-label="Scheduled task prompt" placeholder="Saved prompt (secrets are redacted)" rows={3} value={scheduledDraft.prompt} onChange={(event) => setScheduledDraft({ ...scheduledDraft, prompt: event.target.value })} /><button onClick={async () => { const task = await window.api.scheduledTaskSave({ ...scheduledDraft, id: scheduledEditing || undefined }); setScheduledState({ ...scheduledState, tasks: scheduledEditing ? scheduledState.tasks.map((item: any) => item.id === task.id ? task : item) : [...scheduledState.tasks, task] }); setScheduledEditing(null); setScheduledDraft({ name: '', frequency: 'daily', hours: 4, prompt: '', enabled: true }) }}>{scheduledEditing ? 'Save task' : 'Create task'}</button></div></Card>
    <Card title="Saved tasks">{scheduledState.tasks.length === 0 ? <p>No scheduled tasks yet.</p> : scheduledState.tasks.map((task: any) => <div className="pit-settings-row" key={task.id}><div className="pit-settings-row-copy"><strong>{task.name}</strong><span>{task.frequency === 'every-hours' ? `Every ${task.hours} hours` : task.frequency} · {task.enabled ? 'Active' : 'Paused'}</span><small>{task.runs?.slice(-3).map((run: any) => `${run.status} · ${new Date(run.startedAt).toLocaleString()}`).join(' | ') || 'No runs'}</small></div><div className="pit-settings-control"><button onClick={() => { setScheduledEditing(task.id); setScheduledDraft(task) }}>Edit</button><button onClick={async () => { await window.api.scheduledTaskPause(task.id, !task.enabled); setScheduledState({ ...scheduledState, tasks: scheduledState.tasks.map((item: any) => item.id === task.id ? { ...item, enabled: !task.enabled } : item) }) }}>{task.enabled ? 'Pause' : 'Resume'}</button><button onClick={() => runScheduledNow(task.id)}>Run with approval</button><button onClick={async () => { await window.api.scheduledTaskDelete(task.id); setScheduledState({ ...scheduledState, tasks: scheduledState.tasks.filter((item: any) => item.id !== task.id) }) }}>Delete</button></div></div>)}</Card>
  </> : null
  const toggle = (key: keyof Settings, label: string) => <input type="checkbox" aria-label={label} checked={settings[key] === true} onChange={(event) => { if (key === 'computerUseEnabled' && event.target.checked) void window.api.computerUseEnable?.(); void save({ [key]: event.target.checked }) }} />
  const select = <T extends string,>(key: keyof Settings, label: string, value: T, options: Array<[T, string]>) => <select aria-label={label} value={value} onChange={(event) => { void save({ [key]: event.target.value }) }}>
    {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
  </select>
  const listEditor = (key: 'commandAllowlist' | 'neverRunCommands', label: string, placeholder: string) => <textarea aria-label={label} placeholder={placeholder} rows={4} value={(settings[key] || []).join('\n')} onChange={(event) => { void save({ [key]: event.target.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean) }) }} />
  const computerPage = !query && page === 'Computer use' ? <>
    <Card title="Computer use">
      <SettingRow row={{ page, group: 'Safety', title: 'Enable computer use', description: (window.api.platform || 'win32') === 'win32' ? 'Allow approved desktop actions for your own Windows desktop. Off by default.' : 'Windows only. Computer use is unavailable on this platform.', control: <input type="checkbox" aria-label="Enable computer use" disabled={(window.api.platform || 'win32') !== 'win32'} checked={settings.computerUseEnabled === true} onChange={(event) => { if (event.target.checked) void window.api.computerUseEnable?.(); void save({ computerUseEnabled: event.target.checked }) }} /> }} />
      <SettingRow row={{ page, group: 'Safety', title: 'Screenshot-only always allow', description: 'Permit screenshots without a prompt. Click, type, key and scroll always ask.', control: <input type="checkbox" aria-label="Screenshot-only always allow" disabled={(window.api.platform || 'win32') !== 'win32'} checked={settings.computerUseScreenshotAlwaysAllow === true} onChange={(event) => { void save({ computerUseScreenshotAlwaysAllow: event.target.checked }) }} /> }} />
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Emergency stop</strong><span>Immediately stop pending and future computer actions. Shortcut: Ctrl+Alt+Shift+Esc.</span></div><div className="pit-settings-control"><button onClick={async () => { await window.api.computerUseStop(); await save({ computerUseEnabled: false }) }}>Stop</button></div></div>
      <p className="pit-settings-message">Actions are limited to 30 per minute. Password-like text is masked and long text is truncated in logs. macOS/Linux are not supported yet.</p>
    </Card>
  </> : null
  const addRow = (rows: Row[], pageName: SettingsPage, group: string, title: string, description: string, control: ReactNode) => rows.push({ page: pageName, group, title, description, control })
  const rows: Row[] = []
  const sandboxImage = terminalSandboxInfo?.image

  addRow(rows, 'General', 'Workspace', 'Open workspace', 'Choose the local project for files, tools, and agent context.', <button onClick={async () => {
    const dir = await window.api.openDirectory()
    if (!dir) return
    if (await save({ workspacePath: dir })) { setWorkspacePath(dir); setCurrentDirectory(dir) }
  }}>Open folder</button>)
  addRow(rows, 'General', 'Workspace', 'Current workspace', 'The folder used for this session.', <code title={workspacePath}>{workspacePath || 'None'}</code>)
  addRow(rows, 'General', 'Workspace', 'Refresh project memory', 'Rebuild local context from the open workspace.', <button disabled={!workspacePath} onClick={async () => {
    const result = await window.api.projectMemoryLoad(workspacePath, true)
    if ('error' in result) setMessage(result.error)
    else setProjectMemory(result.content)
  }}>Refresh</button>)
  addRow(rows, 'General', 'Workspace', 'Local project memory', 'Review the current workspace summary.', <details><summary>View</summary><pre>{projectMemory || 'No summary yet.'}</pre></details>)
  addRow(rows, 'General', 'Preferences', 'Dismiss setup checklist', 'Skip onboarding guidance on the next launch.', toggle('setupChecklistDismissed', 'Dismiss setup checklist'))
  addRow(rows, 'General', 'Import / Export', 'Export settings', 'Save providers and preferences without API keys.', <button onClick={() => { const blob = new Blob([JSON.stringify(withoutApiKeys(settings), null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'pit-agent-settings.json'; anchor.click(); URL.revokeObjectURL(url) }}>Export</button>)
  addRow(rows, 'General', 'Import / Export', 'Import settings', 'Merge a key-free settings file while retaining locally stored credentials.', <button onClick={() => { const input = document.createElement('input'); input.type = 'file'; input.accept = '.json,application/json'; input.onchange = async () => { const file = input.files?.[0]; if (!file) return; try { const imported = JSON.parse(await file.text()); if (!imported || !Array.isArray(imported.providers)) throw new Error('missing providers'); const merged = mergeImportedSettings(useStore.getState().settings, imported); const result = await window.api.saveSettings(merged); if ('error' in result) throw new Error(result.error); setSettings({ ...merged, providers: merged.providers.map((provider) => maskProviderForRenderer(provider)) }); setMessage('Settings imported.') } catch { setMessage('Invalid settings file.') } }; input.click() }}>Import</button>)

  addRow(rows, 'Appearance', 'Theme', 'Color theme', 'PIT Brand follows the operating system by default.', <fieldset className="pit-theme-options" aria-label="Appearance theme">{THEME_PREFERENCES.map((theme) => <label key={theme} title={THEME_DESCRIPTIONS[theme]}><input type="radio" name="pit-agent-theme" value={theme} checked={normalizeThemePreference(settings.theme) === theme} onChange={() => { void save({ theme }) }} />{THEME_LABELS[theme]}</label>)}</fieldset>)

  addRow(rows, 'Agents', 'Execution', 'Plan Mode', 'Review a plan before the agent changes files.', toggle('planMode', 'Plan Mode'))
  addRow(rows, 'Agents', 'Execution', 'Agent environment', 'Normal, Smart, or Agentic execution.', select('teamMode', 'Agent environment', settings.teamMode || 'auto', [['off', 'Normal'], ['auto', 'Smart'], ['always', 'Agentic']]))
  addRow(rows, 'Agents', 'Execution', 'Team preset', 'Choose baseline specialist roles.', select('teamPreset', 'Team preset', settings.teamPreset || 'default', (Object.keys(TEAM_PRESET_LABELS) as TeamPreset[]).map((key) => [key, TEAM_PRESET_LABELS[key]])))
  addRow(rows, 'Agents', 'Execution', 'Token budget', 'Control agent team token usage.', select('teamTokenBudget', 'Agentic token budget', settings.teamTokenBudget || 'balanced', [['cheap', 'Cheap'], ['balanced', 'Balanced'], ['strong', 'Strong']] as Array<[TeamTokenBudget, string]>))
  addRow(rows, 'Agents', 'Execution', 'Dynamic specialists', 'Let the agent add read-only specialists when needed.', <input type="checkbox" aria-label="Dynamic specialists" checked={settings.dynamicTeam !== false} onChange={(event) => { void save({ dynamicTeam: event.target.checked }) }} />)
  addRow(rows, 'Agents', 'Execution', 'Auto-run lint/tests and repair', 'Opt in to bounded verification and repair after agent edits.', toggle('autoVerifyFix', 'Auto-run lint/tests and repair'))
  for (const [role, label] of [['analyst', 'Prompt analyst'], ['executor', 'Worker'], ['reviewer', 'Reviewer'], ['verifier', 'Final verifier']] as const) {
    addRow(rows, 'Agents', 'Custom roles', label, 'Optional instructions for this agent role.', <textarea aria-label={label} value={settings.teamProfile?.[role] || ''} rows={2} onChange={(event) => { void save({ teamProfile: { ...settings.teamProfile, [role]: event.target.value } }) }} />)
  }

  addRow(rows, 'Models', 'Provider catalog', 'Providers and API keys', 'Configure cloud providers and local OpenAI-compatible models. Keys stay in the OS credential store.', <span>Configure below</span>)
  addRow(rows, 'Models', 'Local models', 'Built-in local GGUF models', 'Load GGUF files without Ollama, with hardware-fit recommendations and safe download controls.', <button onClick={() => setPage('Models')}>Configure</button>)
  for (const provider of settings.providers) addRow(rows, 'Models', 'Provider catalog', provider.name, `Model: ${provider.model}. Configure key, endpoint, and live models below.`, <span>Configure below</span>)
  addRow(rows, 'Models', 'Model policy', 'Allow paid models', 'Include paid IDs alongside tagged free models in Auto.', toggle('allowPaidModels', 'Allow paid models'))
  addRow(rows, 'Models', 'Model policy', 'Response effort', 'Default reasoning effort for agent replies.', select('responseEffort', 'Response effort', settings.responseEffort || 'medium', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]))
  addRow(rows, 'Models', 'Model policy', 'Local pricing table', 'Edit local cost estimates in the provider cards below.', <span>Configure below</span>)
  addRow(rows, 'Models', 'Model policy', 'Model compare', 'Compare answers from 2-3 models side by side in the chat composer. Off by default. Remote models ask for confirmation before any request is sent.', toggle('modelCompareEnabled', 'Model compare'))

  addRow(rows, 'MCP', 'Servers', 'Enable MCP servers', 'Connect only to servers you configure. Off by default.', <input type="checkbox" aria-label="Enable MCP servers" checked={settings.mcp?.enabled === true} onChange={(event) => { void save({ mcp: normalizeMcpSettings({ ...settings.mcp, enabled: event.target.checked }) }) }} />)

  addRow(rows, 'Tools & Approvals', 'Approvals', 'Run mode', 'Choose when agent tools require approval.', select('permissionMode', 'Run mode', settings.permissionMode || 'ask-risky', [['always', 'Always ask'], ['ask-risky', 'Ask for risky actions'], ['auto', 'Auto-approve safe actions']]))
  addRow(rows, 'Tools & Approvals', 'Approvals', 'Restricted command mode', 'Opt in to workspace-only commands without network, installs, or shell chaining.', toggle('restrictedCommandMode', 'Restricted command mode'))
  addRow(rows, 'Tools & Approvals', 'Approvals', 'Terminal sandbox', 'Choose whether approved agent terminal commands use an OS sandbox. Off keeps existing behavior; Require refuses if unavailable.', select('terminalSandboxMode', 'Terminal sandbox', settings.terminalSandboxMode || 'off', [['off', 'Off'], ['prefer', 'Prefer'], ['require', 'Require']]))
  addRow(rows, 'Tools & Approvals', 'Approvals', 'Integrated terminal sandbox', `Wrap the live integrated terminal shell in an OS sandbox. Off (default) keeps the normal shell. Auto uses the best detected backend; if none can isolate, the terminal opens unsandboxed with a visible "Not sandboxed" banner. Detected backends: ${terminalSandboxInfo ? `${terminalSandboxInfo.detected.backend} (${terminalSandboxInfo.detected.isolated ? 'isolated' : 'not isolated'})${terminalSandboxInfo.available.length > 1 ? `; available: ${terminalSandboxInfo.available.join(', ')}` : ''}` : 'checking…'}.`, select('terminalSandbox', 'Integrated terminal sandbox', settings.terminalSandbox || 'off', [['off', 'Off'], ['auto', 'Auto'], ['docker', 'Docker'], ['bwrap', 'Bubblewrap (Linux)'], ['wsl-bwrap', 'WSL + bubblewrap'], ['sandbox-exec', 'sandbox-exec (macOS)']]))
  addRow(rows, 'Tools & Approvals', 'Approvals', 'Hide secrets from integrated terminal', 'Removes env vars matching token/secret/password/key/credential from the integrated terminal; CLIs that need them may fail. A sandboxed terminal always filters these variables.', toggle('terminalFilterEnv', 'Hide secrets from integrated terminal'))
  addRow(rows, 'Tools & Approvals', 'Approvals', 'Sandbox image', `${sandboxImage ? `Local Docker image ${sandboxImage.name} is ${sandboxImage.present ? 'present' : 'not present'}.` : 'Checking local Docker image…'} Prepare the local alpine:3.20 image required by Docker isolation. Approval is required.`, <button onClick={async () => { const result = await window.api.terminalSandboxPrepareImage(); setMessage(result.success ? 'Sandbox image is ready.' : result.error || 'Sandbox image preparation failed.'); if (result.success) { try { const info = await window.api.terminalSandboxInfo(); if (info) setTerminalSandboxInfo(info) } catch { /* keep the previous image status */ } } }}>Prepare sandbox image</button>)
  addRow(rows, 'Tools & Approvals', 'Approvals', 'Command allowlist', 'One command prefix per line; when non-empty, only listed prefixes may run.', listEditor('commandAllowlist', 'Command allowlist', 'npm test\ngit status'))
  addRow(rows, 'Tools & Approvals', 'Approvals', 'Never-run commands', 'One command prefix per line; these commands are blocked before approval.', listEditor('neverRunCommands', 'Never-run commands', 'git push --force\nrm -rf'))
  addRow(rows, 'Tools & Approvals', 'Approvals', 'Connector tool allows', 'One serverId:toolName per line. Allowed connector writes skip future prompts; remove a line to restore approval.', <textarea aria-label="Connector tool allows" placeholder="server-id:send_note" rows={4} value={(settings.mcpToolAllowlist || []).join('\n')} onChange={(event) => { void save({ mcpToolAllowlist: event.target.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean) }) }} />)
  addRow(rows, 'Tools & Approvals', 'Protection', 'File-deletion protection', 'Agent file deletion requires dangerous-action approval.', <span>Always on</span>)
  addRow(rows, 'Tools & Approvals', 'Protection', 'Outside-workspace protection', 'Mutations outside the open workspace are blocked by the desktop process.', <span>Always on</span>)
  for (const { key, label, detail } of DATA_TOOL_SETTINGS) addRow(rows, 'Tools & Approvals', 'Data tools', label, detail, toggle(key, label))

  addRow(rows, 'Context & Rules', 'Rules', 'Default persona', 'Global default for chats in every workspace. A chat or workspace can pick its own persona. Off by default.', <div className="pit-settings-inline-actions"><select aria-label="Default persona" value={activePersonaId} onChange={(event) => { void save({ activePersonaId: event.target.value }) }}><option value="">Off</option>{personas.map((persona) => <option key={persona.id} value={persona.id}>{persona.name}</option>)}</select><button disabled={!activePersonaId} onClick={() => { void save({ activePersonaId: '' }) }}>Clear default persona</button></div>)
  addRow(rows, 'Context & Rules', 'Rules', 'Workspace persona', workspacePath ? `Default persona for chats in this workspace (${workspacePath}). Overrides the global default.` : 'Open a workspace to set a workspace default persona. Chats without their own choice use it instead of the global default.', <div className="pit-settings-inline-actions"><select aria-label="Workspace persona" value={workspacePersonaId} disabled={!workspacePath} onChange={(event) => { void saveWorkspacePersona(event.target.value) }}><option value="">Use default</option><option value={PERSONA_OFF_ID}>No persona</option>{personas.map((persona) => <option key={persona.id} value={persona.id}>{persona.name}</option>)}</select><button disabled={!workspacePath || !workspacePersonaId} onClick={() => { void saveWorkspacePersona('') }}>Clear workspace persona</button></div>)
  addRow(rows, 'Context & Rules', 'Rules', 'Custom rules', 'Instructions appended to every system prompt.', <textarea aria-label="Custom rules" value={settings.customRules || ''} rows={4} onChange={(event) => { void save({ customRules: event.target.value }) }} />)
  addRow(rows, 'Context & Rules', 'Rules', 'Load AGENTS.md rules into chat context', 'Opt in to bounded, redacted workspace rules.', toggle('workspaceRulesEnabled', 'Load AGENTS.md rules into chat context'))
  addRow(rows, 'Context & Rules', 'Rules', 'Workspace rules', 'Review AGENTS.md context currently loaded.', <details><summary>View</summary><pre>{workspaceRules || 'No rules loaded.'}</pre></details>)
  addRow(rows, 'Context & Rules', 'Rules', 'Mention budget (tokens)', 'Maximum estimated tokens for attached @-mentions in one chat message. Range 100 to 200000. Default: 12,000. Over budget trims the largest file first, then blocks send.', <input type="number" aria-label="Mention budget" min={100} max={200000} value={mentionBudgetDraft} onChange={(event) => setMentionBudgetDraft(event.target.value)} onBlur={() => { const value = clampMentionBudgetTokens(mentionBudgetDraft); setMentionBudgetDraft(String(value)); if (value !== (settings.mentionBudgetTokens ?? MENTION_BUDGET_DEFAULT_TOKENS)) void save({ mentionBudgetTokens: value }) }} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); const value = clampMentionBudgetTokens(mentionBudgetDraft); setMentionBudgetDraft(String(value)); if (value !== (settings.mentionBudgetTokens ?? MENTION_BUDGET_DEFAULT_TOKENS)) void save({ mentionBudgetTokens: value }) } }} />)
  addRow(rows, 'Context & Rules', 'Indexing', 'Automatic indexing', 'Opt in to local repository indexing.', toggle('indexingEnabled', 'Automatic indexing'))
  addRow(rows, 'Context & Rules', 'Indexing', 'Index status', 'Files currently indexed for repository search.', <span>{useStore.getState().repoIndexStatus.files} indexed</span>)
  addRow(rows, 'Context & Rules', 'Indexing', 'Semantic codebase index', 'Opt in to a local semantic index for workspace search. Uses the local embedding model; files stay on this device. Off by default.', <input type="checkbox" aria-label="Semantic codebase index" checked={settings.semanticIndexEnabled === true} onChange={async (event) => { const ok = await save({ semanticIndexEnabled: event.target.checked }); if (ok) void window.api.semanticIndexStatus?.().then(setSemanticIndex).catch(() => {}) }} />)
  addRow(rows, 'Context & Rules', 'Indexing', 'Semantic index size cap (MB)', 'Maximum stored vector size for this workspace. Range 50 to 1000 MB. Default: 200.', <input type="number" aria-label="Semantic index size cap" min={50} max={1000} value={semanticMaxDraft} onChange={(event) => setSemanticMaxDraft(event.target.value)} onBlur={() => { const value = clampSemanticIndexMaxMb(semanticMaxDraft); setSemanticMaxDraft(String(value)); if (value !== (settings.semanticIndexMaxMb ?? SEMANTIC_INDEX_DEFAULT_MAX_MB)) void save({ semanticIndexMaxMb: value }) }} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); const value = clampSemanticIndexMaxMb(semanticMaxDraft); setSemanticMaxDraft(String(value)); if (value !== (settings.semanticIndexMaxMb ?? SEMANTIC_INDEX_DEFAULT_MAX_MB)) void save({ semanticIndexMaxMb: value }) } }} />)
  addRow(rows, 'Context & Rules', 'Indexing', 'Semantic index status', 'Status of the local semantic index for the open workspace.', <div className="pit-settings-inline-actions"><span role="status" data-testid="semantic-index-status">{semanticIndexStatusText(semanticIndex)}</span><button disabled={settings.semanticIndexEnabled !== true || !workspacePath} onClick={async () => { const result = await window.api.semanticIndexRebuild?.(); if (!result) return; if (!result.ok) setMessage(result.error); else setSemanticIndex(result.status) }}>Rebuild index</button><button disabled={!workspacePath} onClick={async () => { const result = await window.api.semanticIndexClear?.(); if (!result) return; if (!result.ok) setMessage(result.error); else setSemanticIndex(result.status) }}>Clear index</button></div>)
  addRow(rows, 'Context & Rules', 'Indexing', 'Autocomplete', 'Opt in to completion features.', toggle('autocompleteEnabled', 'Autocomplete'))
  addRow(rows, 'Context & Rules', 'Indexing', 'Inline suggestions', 'Opt in to inline ghost-text completions in the editor. Uses the active model provider. Off by default.', toggle('inlineSuggestionsEnabled', 'Inline suggestions'))
  addRow(rows, 'Context & Rules', 'Indexing', 'Allow non-local inline providers', 'Send editor context to a hosted provider for ghost-text completions. Off by default; local providers such as Ollama do not need this.', toggle('inlineSuggestionsAllowRemote', 'Allow non-local inline providers'))
  addRow(rows, 'Context & Rules', 'Indexing', 'Edit selection with AI', 'Opt in to Ctrl+K edits of the selection or current line with a diff preview. Off by default.', toggle('selectionEditEnabled', 'Edit selection with AI'))
  addRow(rows, 'Context & Rules', 'Indexing', 'Allow non-local selection edit providers', 'Send the selection to a hosted provider for Ctrl+K edits. Off by default; local providers such as Ollama do not need this.', toggle('selectionEditAllowRemote', 'Allow non-local selection edit providers'))
  addRow(rows, 'Context & Rules', 'Evidence', 'Strict grounding', 'Require file and tool evidence for claims.', toggle('strictGrounding', 'Strict grounding'))
  addRow(rows, 'Context & Rules', 'Memory', 'Global notes', 'Local notes injected into context only when Memory is enabled.', <div className="pit-settings-stack"><textarea aria-label="Global memory notes" rows={3} value={globalNotes} onChange={(event) => { const value = event.target.value; setGlobalNotes(value); void window.api.globalNotesSave(value) }} /><button onClick={() => { setGlobalNotes(''); void window.api.globalNotesSave('') }}>Clear global notes</button></div>)
  addRow(rows, 'Scheduled Tasks', 'Scheduler', 'Scheduled tasks', 'Create daily, weekday, or interval prompts. Runs are paused by default.', <button onClick={() => setPage('Scheduled Tasks')}>Open scheduler</button>)

  addRow(rows, 'Source Control', 'Review', 'Review agent patches per hunk', 'Ask before writing each proposed hunk.', toggle('hunkReviewEnabled', 'Review hunks in source control'))
  addRow(rows, 'Source Control', 'Review', 'Git and branches', 'Open the source control workspace for changes and branch review.', <button onClick={() => setActivePanel('git')}>Open Git</button>)
  addRow(rows, 'Source Control', 'Review', 'Worktrees and draft PRs', 'Create a worktree or draft pull request from the Git screen.', <button onClick={() => setActivePanel('git')}>Open Git</button>)
  addRow(rows, 'Source Control', 'Recovery', 'Checkpoints', 'Pre-edit snapshots can be reviewed and restored from Sessions.', <button onClick={() => setActivePanel('sessions')}>Open Sessions</button>)

  addRow(rows, 'Browser & Network', 'Browser', 'Enable browser tool', 'Allow the agent to open HTTP(S) pages in an isolated window. Off by default.', toggle('browserToolEnabled', 'Enable browser tool'))
  addRow(rows, 'Browser & Network', 'Browser', 'Browser screenshots', 'Agent browser screenshots are saved under the workspace .vd-agent folder.', <span>Workspace local</span>)
  addRow(rows, 'Browser & Network', 'Network', 'Provider requests', 'Prompts go to the selected provider or to local Ollama.', <button onClick={() => setPage('Models')}>Configure</button>)

  addRow(rows, 'Updates', 'Release feed', 'Check after launch', 'Opt in to verified release update checks.', toggle('autoUpdate', 'Check for verified release updates after launch'))
  addRow(rows, 'Updates', 'Release feed', 'Update channel', 'Stable by default; beta is opt in.', select('updateChannel', 'Update channel', settings.updateChannel === 'beta' ? 'beta' : 'stable', [['stable', 'Stable'], ['beta', 'Beta']]))
  addRow(rows, 'Updates', 'Release feed', 'Application updates', updateStatus?.message || 'Updates have not been checked.', <div className="pit-settings-inline-actions"><button onClick={() => { void window.api.checkForUpdates().then(setUpdateStatus) }}>Check now</button>{updateStatus?.state === 'downloaded' ? <button onClick={() => { void window.api.installUpdate().then((result) => { if ('error' in result && result.error) setUpdateStatus({ state: 'error', message: result.error }) }) }}>Restart to install</button> : null}</div>)

  addRow(rows, 'Privacy & Logs', 'Privacy', 'Telemetry', 'No telemetry is transmitted by this build. Off by default.', toggle('telemetryEnabled', 'Telemetry'))
  addRow(rows, 'Privacy & Logs', 'Privacy', 'API key storage', 'Keys are accepted only with secure OS credential storage and are never displayed.', <span>OS credential store</span>)
  addRow(rows, 'Privacy & Logs', 'Audit', 'Action audit log', 'Recent redacted approval and tool outcomes.', <details><summary>View log</summary><div>{auditEvents.length ? auditEvents.map((item, index) => <p key={index}>{item.outcome} · {item.tool || item.action} · {new Date(item.timestamp).toLocaleString()}</p>) : 'No action events recorded yet.'}</div></details>)
  addRow(rows, 'Privacy & Logs', 'Audit', 'Export audit log', 'Save a redacted copy of local action evidence.', <button onClick={async () => { const result = await window.api.exportAuditLog(); setMessage('error' in result && result.error ? result.error : result.cancelled ? 'Export cancelled.' : 'Audit log exported.') }}>Export</button>)
  addRow(rows, 'Privacy & Logs', 'Export', 'Export diagnostics', 'Save private app and health metadata without chat text, paths, or keys.', <button onClick={async () => { const result = await window.api.exportDiagnostics(); setMessage('error' in result && result.error ? result.error : result.cancelled ? 'Export cancelled.' : 'Diagnostics exported.') }}>Export</button>)
  addRow(rows, 'Privacy & Logs', 'Export', 'Import and export settings', 'Settings transfer is available directly in General → Import / Export.', <button onClick={() => setPage('General')}>Open General</button>)
  addRow(rows, 'Privacy & Logs', 'Export', 'Export conversations', 'Save a session as JSON or Markdown from Sessions.', <button onClick={() => setActivePanel('sessions')}>Open Sessions</button>)

  addRow(rows, 'Beta', 'Opt-in features', 'Offline OCR', 'Use local OCR tools after explicit approval.', toggle('ocrToolEnabled', 'Offline OCR'))
  addRow(rows, 'Beta', 'Opt-in features', 'Beta update channel', 'Receive beta updates when update checks are enabled.', <input type="checkbox" aria-label="Beta update channel" checked={settings.updateChannel === 'beta'} onChange={(event) => { void save({ updateChannel: event.target.checked ? 'beta' : 'stable' }) }} />)

  addRow(rows, 'Help/Docs', 'Help', 'Documentation', 'Read setup, security, privacy, and usage guides.', <a href={REPO_URL + '/blob/main/README.md'} target="_blank" rel="noopener noreferrer">Open docs ↗</a>)
  addRow(rows, 'Help/Docs', 'Help', 'Keyboard shortcuts', 'Open the command palette to see available actions.', <button onClick={() => useStore.getState().toggleCommandPalette()}>Open palette</button>)
  const supportHref = supportDonateHref()
  addRow(rows, 'Help/Docs', 'About', `About ${APP_NAME}`, `Version ${APP_VERSION}.`, <div aria-label={`About ${APP_NAME}`}>Built by Productive IT. {COPYRIGHT}<div className="pit-settings-links"><a href={AUTHOR_URL} target="_blank" rel="noopener noreferrer">Author ↗</a><a href={REPO_URL} target="_blank" rel="noopener noreferrer">Repository ↗</a><a href={LICENSE_URL} target="_blank" rel="noopener noreferrer">License ↗</a>{supportHref ? <a href={supportHref} target="_blank" rel="noopener noreferrer">Support {APP_NAME} ↗</a> : null}</div></div>)

  const results = searchSettings(rows, query)
  const visiblePages = useMemo(() => query.trim() ? SETTINGS_PAGES.filter((candidate) => results.some((item) => item.page === candidate) || candidate.toLocaleLowerCase().includes(query.toLocaleLowerCase())) : SETTINGS_PAGES, [query, results])
  const visibleRows = query.trim() ? results : rows.filter((row) => row.page === page)
  const grouped = Array.from(new Set(visibleRows.map((row) => query.trim() ? `${row.page} / ${row.group}` : row.group)))

  const saveMcp = async (servers: McpServerConfig[]) => {
    await save({ mcp: normalizeMcpSettings({ enabled: settings.mcp?.enabled === true, servers }) })
  }
  const saveMcpDraft = async () => {
    const name = mcpDraft.name.trim()
    const id = mcpEditing || name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
    const candidate = normalizeMcpServer(mcpDraft.transport === 'stdio'
      ? { id, name, transport: 'stdio', command: mcpDraft.command, args: mcpDraft.args.split(/\s+/).filter(Boolean) }
      : { id, name, transport: mcpDraft.transport, url: mcpDraft.url })
    if (!candidate) { setMessage('Enter a name and a valid command or credential-free HTTP(S) URL.'); return }
    const servers = settings.mcp?.servers || []
    if (!mcpEditing && servers.some((server) => server.id === id)) { setMessage('A server with that name already exists.'); return }
    if (await save({ mcp: normalizeMcpSettings({ enabled: settings.mcp?.enabled === true, servers: mcpEditing ? servers.map((server) => server.id === id ? { ...candidate, enabled: server.enabled } : server) : [...servers, candidate] }) })) {
      setMcpDraft({ name: '', transport: 'stdio', command: '', args: '', url: '' }); setMcpEditing(null)
    }
  }
  const approveRepoMcp = async () => {
    setRepoMcpMessage('')
    try {
      const result = await window.api.repoMcpApprove()
      if ('error' in result) { setRepoMcpMessage(result.error); return }
      setRepoMcp(result.status)
      setRepoMcpMessage('Approved .agents/mcp.json for this exact config hash. Repo servers can connect while MCP is enabled.')
    } catch (error) {
      setRepoMcpMessage(error instanceof Error ? error.message : 'Could not approve .agents/mcp.json.')
    }
  }
  const revokeRepoMcp = async () => {
    setRepoMcpMessage('')
    try {
      const result = await window.api.repoMcpRevoke()
      if ('error' in result) { setRepoMcpMessage(result.error); return }
      setRepoMcp(result.status)
      setRepoMcpMessage(`Revoked .agents/mcp.json approval. ${result.disconnected.length ? `Disconnected: ${result.disconnected.join(', ')}.` : 'No active repo servers were connected.'}`)
    } catch (error) {
      setRepoMcpMessage(error instanceof Error ? error.message : 'Could not revoke .agents/mcp.json approval.')
    }
  }
  const testMcp = async (server: McpServerConfig) => {
    setMcpOutput((current) => ({ ...current, [server.id]: 'Testing server…' }))
    try {
      const result = await window.api.toolExecute({ name: 'mcp_list_tools', args: { serverId: server.id }, workspace: workspacePath, sessionId: 'settings-mcp-test' })
      if (result.error) setMcpErrors((current) => ({ ...current, [server.id]: result.error! }))
      else setMcpErrors((current) => { const next = { ...current }; delete next[server.id]; return next })
      setMcpOutput((current) => ({ ...current, [server.id]: result.error || result.result || 'Server responded without tools.' }))
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Server test failed.'
      setMcpErrors((current) => ({ ...current, [server.id]: detail }))
      setMcpOutput((current) => ({ ...current, [server.id]: detail }))
    }
  }

  const memoryPage = !query && page === 'Memory' ? <>
    <Card title="Local memory">
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Enable local memory</strong><span>Opt in to redacted notes stored only on this device. OFF by default.</span></div><div className="pit-settings-control"><input type="checkbox" aria-label="Enable local memory" checked={settings.memoryEnabled === true} onChange={(event) => { void save({ memoryEnabled: event.target.checked }) }} /></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Semantic memory</strong><span>{semanticStatus.notice || (semanticStatus.available ? `Embedding model: ${semanticStatus.modelId || 'local'}` : 'Keyword search (no embedding model). Download a small embedding GGUF from Local models to enable semantic ranking.')}</span></div><div className="pit-settings-control pit-settings-stack"><input type="checkbox" aria-label="Semantic memory" checked={settings.semanticMemoryEnabled === true} disabled={settings.memoryEnabled !== true || !(localModelState.models || []).some((model) => /embed|nomic|bge/i.test(model.name))} onChange={(event) => { void save({ semanticMemoryEnabled: event.target.checked }); void window.api.memorySemanticStatus().then(setSemanticStatus).catch(() => {}) }} /><select aria-label="Embedding model" value={settings.semanticMemoryModelId || ''} disabled={settings.memoryEnabled !== true} onChange={(event) => { void save({ semanticMemoryModelId: event.target.value || undefined }).then(() => window.api.memorySemanticStatus().then(setSemanticStatus)).catch(() => {}) }}><option value="">Automatic embedding model</option>{(localModelState.models || []).filter((model) => /embed|nomic|bge/i.test(model.name)).map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</select>{!(localModelState.models || []).some((model) => /embed|nomic|bge/i.test(model.name)) && <button onClick={() => setPage('Models')}>Download embedding model</button>}</div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Memory relevance limit</strong><span>Maximum number of matching memories added to a request. Default: 5.</span></div><div className="pit-settings-control"><input aria-label="Memory top K" type="number" min="1" max="50" value={settings.memory?.topK ?? 5} onChange={(event) => { void save({ memory: { topK: Number(event.target.value), minScore: settings.memory?.minScore ?? 0.55 } }) }} /></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Minimum semantic score</strong><span>Normalized cosine cutoff for semantic matches. Default: 0.55.</span></div><div className="pit-settings-control"><input aria-label="Memory minimum score" type="number" min="0" max="1" step="0.01" value={settings.memory?.minScore ?? 0.55} onChange={(event) => { void save({ memory: { topK: settings.memory?.topK ?? 5, minScore: Number(event.target.value) } }) }} /></div></div>
      <div className="pit-settings-row"><div className="pit-settings-row-copy"><strong>Add memory</strong><span>Secrets, keys, passwords, tokens and private keys are rejected.</span></div><div className="pit-settings-control pit-settings-stack"><select aria-label="Memory scope" value={memoryScope} onChange={(event) => setMemoryScope(event.target.value as 'global' | 'workspace')}><option value="workspace">Workspace</option><option value="global">Global</option></select><textarea aria-label="Memory content" rows={3} value={memoryDraft} onChange={(event) => setMemoryDraft(event.target.value)} /><button disabled={settings.memoryEnabled !== true || !memoryDraft.trim()} onClick={async () => { const result = await window.api.memorySave({ scope: memoryScope, workspace: workspacePath, content: memoryDraft, semantic: settings.semanticMemoryEnabled === true }); if ('error' in result) setMessage(result.error); else { setMemoryDraft(''); setMemoryEntries(await window.api.memoryList(undefined, workspacePath)); setMessage(result.indexing ? 'Memory saved locally. Indexing…' : 'Memory saved locally.') } }}>Save</button></div></div>
    </Card>
    <Card title="Saved entries"><div className="pit-settings-stack">{memoryEntries.length ? memoryEntries.map((entry) => <div className="pit-settings-row" key={entry.id}><div className="pit-settings-row-copy"><strong>{entry.scope === 'workspace' ? 'Workspace' : 'Global'} memory</strong><span>{entry.content}</span></div><div className="pit-settings-control"><button onClick={async () => { await window.api.memoryDelete(entry.id); setMemoryEntries(await window.api.memoryList(undefined, workspacePath)) }}>Delete</button></div></div>) : <p className="pit-settings-empty">No saved memory entries.</p>}<div className="pit-settings-control"><button disabled={!memoryEntries.length} onClick={async () => { await window.api.memoryClear(memoryScope, workspacePath); setMemoryEntries(await window.api.memoryList(undefined, workspacePath)) }}>Clear {memoryScope} memory</button><button disabled={!memoryEntries.length} onClick={async () => { const selected = await window.api.memoryExport(memoryScope, workspacePath); const blob = new Blob([JSON.stringify(selected, null, 2)], { type: 'application/json' }); const anchor = document.createElement('a'); anchor.href = URL.createObjectURL(blob); anchor.download = `pit-agent-memory-${memoryScope}.json`; anchor.click(); URL.revokeObjectURL(anchor.href) }}>Export {memoryScope}</button></div></div></Card>
  </> : null

  const personaPage = !query && page === 'Context & Rules' ? <Card title="Personas">
    {personas.length === 0
      ? <p className="pit-settings-empty">No personas yet. Create one below.</p>
      : personas.map((persona) => <div className="pit-settings-row" key={persona.id}>
        <div className="pit-settings-row-copy"><strong>{persona.name}{[persona.id === activePersonaId ? 'Default' : '', persona.id === workspacePersonaId ? 'Workspace' : ''].filter(Boolean).map((tag) => ` · ${tag}`).join('')}</strong><span>{persona.instructions}</span>{personaOverrideWarnings(persona.instructions).map((phrase) => <span key={phrase} role="alert" className="pit-settings-warning">Possible override wording: "{phrase}". A persona never replaces safety rules or workspace grounding.</span>)}</div>
        <div className="pit-settings-control">
          <button onClick={() => setPersonaDraft({ id: persona.id, name: persona.name, instructions: persona.instructions })}>Edit persona</button>
          <button onClick={() => { void deletePersona(persona.id) }}>Delete persona</button>
        </div>
      </div>)}
    <div className="pit-mcp-form">
      <strong>{personaDraft.id ? 'Edit persona' : 'Create persona'}</strong>
      <input aria-label="Persona name" placeholder="Persona name" value={personaDraft.name} onChange={(event) => setPersonaDraft({ ...personaDraft, name: event.target.value })} />
      <textarea aria-label="Persona instructions" placeholder="Extra instructions that add to the system prompt" rows={4} value={personaDraft.instructions} onChange={(event) => setPersonaDraft({ ...personaDraft, instructions: event.target.value })} />
      {draftWarnings.length > 0 && <p role="alert" className="pit-settings-warning">Possible override wording: "{draftWarnings[0]}". A persona never replaces safety rules or workspace grounding.</p>}
      <button onClick={() => { void savePersonaDraft() }}>{personaDraft.id ? 'Save persona' : 'Create persona'}</button>
      {personaDraft.id && <button onClick={() => setPersonaDraft({ id: '', name: '', instructions: '' })}>Cancel persona edit</button>}
    </div>
  </Card> : null

  const previewPage = !query && page === 'Context & Rules' ? <Card title="System prompt preview">
    <p className="pit-settings-empty" style={{ margin: '12px 0 0' }}>Read-only preview for the current chat and settings. It uses the same context and prompt builder as chat requests, so it shows the base prompt, session, memory notes, conversation summary, context rules, user rules, and persona, and updates when these change. Memory notes follow the latest user message in this chat.</p>
    {personaOverrideWarnings(previewPersona?.instructions).map((phrase) => <p key={phrase} role="alert" className="pit-settings-warning">The active persona contains override wording: "{phrase}". A persona never replaces safety rules or workspace grounding.</p>)}
    <pre className="pit-settings-preview" aria-label="System prompt preview text">{previewPrompt}</pre>
  </Card> : null

  return <div className="pit-settings-shell">
    <aside className="pit-settings-nav" aria-label="Settings navigation">
      <button className="pit-settings-back" onClick={() => setActivePanel('chat')}>← Back</button>
      <label className="pit-settings-search-label">Search settings<input aria-label="Search settings" placeholder="Search Settings" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <nav>{visiblePages.map((item) => <button key={item} className={page === item && !query ? 'active' : ''} onClick={() => { setPage(item); setQuery('') }}>{item}</button>)}</nav>
    </aside>
    <main className="pit-settings-main">
      <header><h2>{query ? 'Search results' : page}</h2>{query && <p>{results.length} matching settings across all pages</p>}</header>
      {page === 'Models' && !query ? <ModelsNativePage /> : memoryPage || connectorPage || scheduledPage || computerPage || grouped.map((group) => <Card key={group} title={group}>{visibleRows.filter((row) => (query.trim() ? `${row.page} / ${row.group}` : row.group) === group).map((row) => <SettingRow key={`${row.page}-${row.title}`} row={row} />)}</Card>)}
      {page === 'MCP' && !query && <Card title="Repository config (.agents/mcp.json)">
        {!workspacePath ? <p className="pit-settings-empty">Open a workspace to check for .agents/mcp.json.</p> : !repoMcp ? <p className="pit-settings-empty">{repoMcpMessage || 'Checking .agents/mcp.json…'}</p> : (
          <div className="pit-mcp-repo">
            <div className="pit-settings-row">
              <div className="pit-settings-row-copy">
                <strong>.agents/mcp.json <small>Repo-discovered servers · off by default</small></strong>
                <span>{!repoMcp.exists ? 'No .agents/mcp.json in the active workspace. Nothing is loaded from the repository.' : repoMcp.approved ? `Approved for config hash ${repoMcp.hash?.slice(0, 12)}…. Repo servers connect only while MCP is enabled.` : repoMcp.stale ? 'The file changed after approval. Approve the new hash before these servers can connect again.' : 'Not approved. Review this file and approve to allow these servers to connect.'}</span>
              </div>
              <div className="pit-settings-control">
                {repoMcp.exists && repoMcp.valid && !repoMcp.approved && <button onClick={() => { void approveRepoMcp() }}>Approve .agents/mcp.json</button>}
                {(repoMcp.approved || repoMcp.stale) && <button onClick={() => { void revokeRepoMcp() }}>Revoke .agents/mcp.json</button>}
              </div>
            </div>
            {repoMcp.error && <p role="alert" className="pit-settings-error">{repoMcp.error}</p>}
            {repoMcp.stale && <p role="status">Approval is stale for the current file hash. Repo servers are blocked until you approve again.</p>}
            {repoMcp.exists && repoMcp.valid && (repoMcp.servers.length === 0 ? <p className="pit-settings-empty">The file defines no servers.</p> : repoMcp.servers.map((server) => (
              <div className="pit-mcp-server" key={server.id}>
                <div className="pit-settings-row-copy"><strong>{server.name} <small>.agents/mcp.json</small></strong><span>{server.transport === 'stdio' ? `${server.command} ${(server.args || []).join(' ')}` : server.url} · server id {server.id}</span></div>
                <div className="pit-settings-control"><span className="badge">{repoMcp.approved ? (server.enabled ? 'Approved' : 'Disabled in file') : repoMcp.stale ? 'Needs re-approval' : 'Not approved'}</span></div>
              </div>
            )))}
            {repoMcpMessage && <p className="pit-settings-message" role="status">{repoMcpMessage}</p>}
          </div>
        )}
      </Card>}
      {page === 'MCP' && !query && <Card title="Configured servers">
        {(settings.mcp?.servers || []).map((server) => <div className="pit-mcp-server" key={server.id}>
          <div className="pit-settings-row-copy"><strong>{server.name} {mcpErrors[server.id] && <em role="alert">Error</em>}</strong><span>{server.transport === 'stdio' ? `${server.command} ${(server.args || []).join(' ')}` : server.url}</span></div>
          <div className="pit-settings-control"><input type="checkbox" aria-label={`Enable MCP server ${server.name}`} checked={server.enabled !== false} onChange={(event) => { void saveMcp((settings.mcp?.servers || []).map((item) => item.id === server.id ? { ...item, enabled: event.target.checked } : item)) }} />
            <button onClick={() => { setMcpEditing(server.id); setMcpDraft({ name: server.name, transport: server.transport, command: server.command || '', args: (server.args || []).join(' '), url: server.url || '' }) }}>Edit</button>
            <button disabled={settings.mcp?.enabled !== true || server.enabled === false} onClick={() => { void testMcp(server) }}>Test</button>
            <button onClick={() => { void saveMcp((settings.mcp?.servers || []).filter((item) => item.id !== server.id)) }}>Remove</button>
            {mcpOutput[server.id] && <details><summary>Show output</summary><pre>{mcpOutput[server.id]}</pre></details>}
          </div>
        </div>)}
        <div className="pit-mcp-form"><strong>{mcpEditing ? 'Edit MCP server' : 'Add MCP server'}</strong>
          <input aria-label="MCP server name" placeholder="Server name" value={mcpDraft.name} onChange={(event) => setMcpDraft({ ...mcpDraft, name: event.target.value })} />
          <select aria-label="MCP transport" value={mcpDraft.transport} onChange={(event) => setMcpDraft({ ...mcpDraft, transport: event.target.value as 'stdio' | 'http' | 'sse' })}><option value="stdio">stdio</option><option value="http">HTTP</option><option value="sse">SSE</option></select>
          {mcpDraft.transport === 'stdio' ? <><input aria-label="MCP command" placeholder="Command" value={mcpDraft.command} onChange={(event) => setMcpDraft({ ...mcpDraft, command: event.target.value })} /><input aria-label="MCP arguments" placeholder="Arguments" value={mcpDraft.args} onChange={(event) => setMcpDraft({ ...mcpDraft, args: event.target.value })} /></> : <input aria-label="MCP URL" placeholder="http://127.0.0.1:port/mcp" value={mcpDraft.url} onChange={(event) => setMcpDraft({ ...mcpDraft, url: event.target.value })} />}
          <button onClick={() => { void saveMcpDraft() }}>{mcpEditing ? 'Save MCP server' : 'Add MCP server'}</button>
          {mcpEditing && <button onClick={() => { setMcpEditing(null); setMcpDraft({ name: '', transport: 'stdio', command: '', args: '', url: '' }) }}>Cancel</button>}
        </div>
      </Card>}
      {personaPage}
      {previewPage}
      {query && results.length === 0 && <p>No settings found.</p>}
      {message && <p className="pit-settings-message" role="status">{message}</p>}
    </main>
  </div>
}
