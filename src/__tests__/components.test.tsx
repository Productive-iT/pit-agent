/**
 * @author Virender Dhiman
 * @year 2025
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Component rendering tests
 * Covers: Sidebar, ErrorBoundary, SearchResults, SettingsPanel, FileBrowser
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { useStore } from '../store'
import ErrorBoundary from '../components/ErrorBoundary'
import SearchResults from '../components/SearchResults'
import SettingsPanel from '../components/SettingsPanel'
import ModelsNativePage from '../components/ModelsNativePage'
import AgentChat from '../components/AgentChat'
import { buildTaskReviewSummary } from '../components/TaskPanel'
import TaskPanel from '../components/TaskPanel'
import SessionsPanel from '../components/SessionsPanel'
import PrerequisiteSetup from '../components/PrerequisiteSetup'
import type { AgentTask } from '../types'
import { PERSONA_OFF_ID } from '../lib/personas'

// Reset store
beforeEach(() => {
  const state = useStore.getState()
  state.setWorkspacePath('')
  state.setSearchResults(null)
  state.setActivePanel('chat')
  useStore.setState({ tasks: [], fileEditHistory: [], toolExecutions: [], lastVerification: undefined, latestCheckpoint: undefined })
})

describe('ErrorBoundary', () => {
  it('renders children when no error', () => {
    render(
      <ErrorBoundary>
        <div>Test content</div>
      </ErrorBoundary>
    )
    expect(screen.getByText('Test content')).toBeInTheDocument()
  })

  it('renders error UI when child throws', () => {
    const boundary = new ErrorBoundary({ children: null })
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error('Test error'))
    render(boundary.render() as any)
    expect(screen.getByText(/Something went wrong/)).toBeInTheDocument()
  })

  it('shows error details in development', () => {
    const boundary = new ErrorBoundary({ children: null })
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error('Specific error message'))
    render(boundary.render() as any)
    expect(screen.getByText(/Specific error message/)).toBeInTheDocument()
  })

  it('has a reload button', () => {
    const boundary = new ErrorBoundary({ children: null })
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error('Test'))
    render(boundary.render() as any)
    expect(screen.getByText(/Reload/)).toBeInTheDocument()
  })
})

describe('SearchResults', () => {
  it('renders empty state when no results', () => {
    render(<SearchResults />)
    expect(screen.getByText('🔍 Search Results')).toBeInTheDocument()
  })

  it('shows match count', () => {
    useStore.getState().setSearchResults('file.ts:1: test match\nfile.ts:5: another match')
    render(<SearchResults />)
    expect(screen.getByText('2 matches')).toBeInTheDocument()
  })

  it('renders parsed result lines', () => {
    useStore.getState().setSearchResults('src/main.ts:42: const x = 1\nsrc/utils.ts:10: function foo()')
    render(<SearchResults />)
    expect(screen.getByText('src/main.ts')).toBeInTheDocument()
    expect(screen.getByText(/42/)).toBeInTheDocument()
  })

  it('has a close button', () => {
    render(<SearchResults />)
    expect(screen.getByText('✕ Close')).toBeInTheDocument()
  })
})

describe('Store — Setters work correctly', () => {
  it('setSelectedFile updates selected file', () => {
    useStore.getState().setSelectedFile('/path/to/file.ts')
    expect(useStore.getState().selectedFile).toBe('/path/to/file.ts')
  })

  it('toggleTerminal toggles terminal visibility', () => {
    const initial = useStore.getState().showTerminal
    useStore.getState().toggleTerminal()
    expect(useStore.getState().showTerminal).toBe(!initial)
  })

  it('setPanel updates active panel', () => {
    useStore.getState().setActivePanel('settings')
    expect(useStore.getState().activePanel).toBe('settings')
  })
})

describe('SettingsPanel — provider onboarding', () => {
  it('keeps AGENTS.md injection off by default and saves the opt-in toggle', async () => {
    useStore.getState().setSettings({ ...useStore.getState().settings, workspaceRulesEnabled: undefined })
    vi.mocked(window.api.saveSettings).mockResolvedValueOnce({ success: true })
    render(<SettingsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Context & Rules' }))
    const toggle = screen.getByRole('checkbox', { name: /Load AGENTS\.md rules into chat context/ })
    expect(toggle).not.toBeChecked()
    await act(async () => fireEvent.click(toggle))
    await waitFor(() => expect(useStore.getState().settings.workspaceRulesEnabled).toBe(true))
    expect(window.api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ workspaceRulesEnabled: true }))
    useStore.getState().setSettings({ ...useStore.getState().settings, workspaceRulesEnabled: false })
  })

  it('keeps MCP disabled by default and saves a validated HTTP server', async () => {
    useStore.getState().setSettings({ ...useStore.getState().settings, mcp: undefined })
    vi.mocked(window.api.saveSettings).mockResolvedValue({ success: true })
    render(<SettingsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'MCP' }))
    const toggle = screen.getByRole('checkbox', { name: /Enable MCP servers/ })
    expect(toggle).not.toBeChecked()
    await act(async () => fireEvent.click(toggle))
    await waitFor(() => expect(useStore.getState().settings.mcp?.enabled).toBe(true))
    fireEvent.change(screen.getByRole('textbox', { name: 'MCP server name' }), { target: { value: 'Fixture' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'MCP transport' }), { target: { value: 'http' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'MCP URL' }), { target: { value: 'http://127.0.0.1:4312/mcp' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add MCP server' })))
    expect(useStore.getState().settings.mcp?.servers).toMatchObject([{ id: 'fixture', transport: 'http', url: 'http://127.0.0.1:4312/mcp' }])
  })

  it('shows all six Appearance choices and keeps an explicit System selection', async () => {
    useStore.getState().setSettings({ ...useStore.getState().settings, theme: 'system' })
    vi.mocked(window.api.saveSettings).mockResolvedValueOnce({ success: true })
    render(<SettingsPanel />)

    expect(useStore.getState().settings.theme).toBe('system')
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }))
    expect(screen.getByRole('group', { name: 'Appearance theme' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /PIT Brand \(default\)/ })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /System/ })).toBeChecked()
    expect(screen.getByRole('radio', { name: /Pink Light/ })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Pink Dark/ })).toBeInTheDocument()

    await act(async () => fireEvent.click(screen.getByRole('radio', { name: /Pink Light/ })))
    await waitFor(() => expect(useStore.getState().settings.theme).toBe('pink-light'))
    expect(window.api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ theme: 'pink-light' }))
  })

  it('selects PIT Brand when no preference was saved, without replacing an explicit System choice', async () => {
    useStore.getState().setSettings({ ...useStore.getState().settings, theme: undefined })
    vi.mocked(window.api.saveSettings).mockResolvedValueOnce({ success: true })
    render(<SettingsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }))
    const pitBrand = screen.getByRole('radio', { name: /PIT Brand \(default\)/ })
    expect(pitBrand).toBeChecked()

    await act(async () => fireEvent.click(screen.getByRole('radio', { name: /^System/ })))
    await waitFor(() => expect(useStore.getState().settings.theme).toBe('system'))
    expect(screen.getByRole('radio', { name: /^System/ })).toBeChecked()
    expect(window.api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ theme: 'system' }))
  })

  it('shows the build commit in the About card', () => {
    render(<SettingsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Help/Docs' }))
    expect(screen.getByText(/Version/)).toBeInTheDocument()
  })

  it('shows the Support PIT Agent link with the production SUPPORT_URL for external open', () => {
    render(<SettingsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Help/Docs' }))
    const support = screen.getByRole('link', { name: /Support PIT Agent/ })
    expect(support).toHaveAttribute('href', 'https://productiveit.in/support/')
    expect(support).toHaveAttribute('target', '_blank')
    expect(support).toHaveAttribute('rel', expect.stringContaining('noopener'))
    expect(screen.getByRole('link', { name: /Author/ })).toBeInTheDocument()
  })

  it('shows first-run key guidance when only local providers are configured', () => {
    useStore.getState().setSettings({ ...useStore.getState().settings, providers: [
      { id: 'ollama', name: 'Ollama', apiKey: '', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:7b' },
    ], activeProvider: 'ollama' })
    render(<AgentChat />)
    expect(screen.getByText(/Add an API key in Settings/)).toBeInTheDocument()
  })

  it('shows a secure-storage error instead of claiming an unsaved provider key', async () => {
    useStore.getState().setSettings({ ...useStore.getState().settings, providers: [
      { id: 'groq', name: 'Groq', apiKey: '', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama' },
    ], activeProvider: 'groq' })
    render(<SettingsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Models' }))
    vi.mocked(window.api.saveSettings).mockResolvedValueOnce({ error: 'Secure OS key storage is unavailable. No API key was saved.' })
    fireEvent.change(screen.getByPlaceholderText('Enter your API key...'), { target: { value: 'synthetic-example-key' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Save Changes/ })))
    expect((await screen.findAllByText(/Secure OS key storage is unavailable/)).length).toBeGreaterThan(0)
    expect(useStore.getState().settings.providers[0].hasKey).not.toBe(true)
  })
  it('keeps advanced capabilities off until explicitly selected', () => {
    vi.mocked(window.api.saveSettings).mockResolvedValueOnce({ success: true })
    useStore.getState().setSettings({ ...useStore.getState().settings, providers: [
      { id: 'ollama', name: 'Ollama', apiKey: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5-coder:7b' },
    ], activeProvider: 'ollama' })
    render(<SettingsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Context & Rules' }))
    for (const name of ['Autocomplete', 'Automatic indexing']) {
      expect(screen.getByRole('checkbox', { name })).not.toBeChecked()
    }
    fireEvent.click(screen.getByRole('checkbox', { name: 'Autocomplete' }))
    expect(window.api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ autocompleteEnabled: true }))
  })

  it('detects installed Ollama models without pulling and requires consent for the suggested small model', async () => {
    useStore.getState().setSettings({ ...useStore.getState().settings, providers: [
      { id: 'ollama', name: 'Ollama', apiKey: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5-coder:7b' },
    ], activeProvider: 'ollama' })
    vi.mocked(window.api.ollamaModels).mockResolvedValue({ models: ['small-local:latest'] })
    render(<ModelsNativePage />)
    fireEvent.click(screen.getByRole('button', { name: 'Detect installed models' }))
    expect(await screen.findByText('small-local:latest')).toBeInTheDocument()
    expect(window.api.ollamaPullSmallModel).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Pull small model/ })).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: /I agree to download/ }))
    expect(screen.getByRole('button', { name: /Pull small model/ })).toBeEnabled()
  })
  it('explains the local Ollama and API-key setup paths', () => {
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [
        { id: 'ollama', name: '🦙 Ollama', apiKey: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', freeTier: true },
        { id: 'groq', name: 'Groq', apiKey: 'api-key', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama', freeTier: true },
      ],
      activeProvider: 'ollama',
    })

    render(<ModelsNativePage />)

    expect(screen.getByText(/Local Ollama/)).toBeInTheDocument()
    expect(screen.getByText(/runtime separately/)).toBeInTheDocument()
    expect(screen.getAllByRole('status', { name: 'Provider setup status' }).some((node) => node.textContent?.includes('Configured · not verified'))).toBe(true)
  })

  it('does not call an Ollama placeholder a ready local server', () => {
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [
        { id: 'ollama', name: 'Ollama', apiKey: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', freeTier: true },
        { id: 'groq', name: 'Groq', apiKey: 'secret', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama', freeTier: true },
      ],
      activeProvider: 'groq',
    })

    render(<ModelsNativePage />)

    expect(screen.getByText(/⚠ Configured · not verified/)).toBeInTheDocument()
    expect(screen.queryByText(/Local server ready/)).not.toBeInTheDocument()
    expect(screen.getByText(/API key set/)).toBeInTheDocument()
    expect(screen.getAllByRole('status', { name: 'Provider setup status' }).some((node) => node.textContent?.includes('API key set'))).toBe(true)
  })

  it('shows local health evidence only after a successful request is recorded', () => {
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [
        {
          id: 'ollama', name: 'Ollama', apiKey: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', freeTier: true,
          performance: { successes: 1, failures: 0, avgLatencyMs: 120, lastUsedAt: 1 },
        },
      ],
      activeProvider: 'ollama',
    })

    render(<ModelsNativePage />)

    expect(screen.getByRole('status', { name: 'Provider setup status' })).toHaveTextContent('Local provider verified')
    expect(screen.queryByText(/Configured · not verified/)).not.toBeInTheDocument()
  })
})

describe('PrerequisiteSetup — consent and skip', () => {
  beforeEach(() => {
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      setupChecklistDismissed: false,
      providers: [{ id: 'ollama', name: 'Ollama', apiKey: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2' }],
    })
  })

  it('does not enable a download until consent and an expected hash are provided', async () => {
    render(<PrerequisiteSetup />)
    const download = screen.getAllByRole('button', { name: 'Download, verify & launch' })[0]
    expect(download).toBeDisabled()

    fireEvent.click(screen.getByLabelText('Consent to set up VS Code'))
    expect(download).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Expected SHA-256 for VS Code'), { target: { value: 'a'.repeat(64) } })
    await waitFor(() => expect(download).toBeEnabled())
  })

  it('skips the checklist explicitly and persists the dismissed state', async () => {
    vi.mocked(window.api.saveSettings).mockResolvedValueOnce({ success: true })
    render(<PrerequisiteSetup />)
    fireEvent.click(screen.getByRole('button', { name: 'Skip use defaults' }))
    expect(window.api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ setupChecklistDismissed: true }))
    expect(window.api.ollamaPullSmallModel).not.toHaveBeenCalled()
  })

  it('closes the setup dialog on Escape without permanently dismissing', async () => {
    render(<PrerequisiteSetup />)
    expect(screen.getByRole('dialog', { name: /Customize/ })).toBeInTheDocument()
    vi.mocked(window.api.saveSettings).mockClear()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Customize/ })).not.toBeInTheDocument())
    expect(window.api.saveSettings).not.toHaveBeenCalled()
    expect(useStore.getState().settings.setupChecklistDismissed).not.toBe(true)
  })

  it('keeps focus inside the setup dialog across settings re-renders', async () => {
    render(<PrerequisiteSetup />)
    const dialog = screen.getByRole('dialog', { name: /Customize/ })
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    const continueBtn = screen.getByRole('button', { name: /Continue to/ })
    continueBtn.focus()
    expect(document.activeElement).toBe(continueBtn)

    act(() => {
      const current = useStore.getState().settings
      useStore.getState().setSettings({ ...current, goal: `focus-stability-${Date.now()}` })
    })
    await act(async () => { await Promise.resolve() })

    expect(document.activeElement).toBe(continueBtn)
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(useStore.getState().settings.setupChecklistDismissed).not.toBe(true)
  })

  it('opens Advanced without enabling optional settings', async () => {
    vi.mocked(window.api.saveSettings).mockResolvedValueOnce({ success: true })
    render(<PrerequisiteSetup />)
    fireEvent.click(screen.getByRole('button', { name: 'Customize settings and models' }))
    await waitFor(() => expect(useStore.getState().activePanel).toBe('settings'))
    expect(useStore.getState().advancedSettingsRequested).toBe(true)
    expect(useStore.getState().settings).toEqual(expect.objectContaining({ setupChecklistDismissed: true }))
    expect(useStore.getState().settings.ocrToolEnabled).not.toBe(true)
  })
})

describe('TaskPanel — post-run review', () => {
  it('exposes a unified review and keyboard task navigation', () => {
    const addTask = useStore.getState().addTask
    addTask({ id: 'first', title: 'First task', status: 'done', createdAt: 1, steps: [] })
    addTask({ id: 'second', title: 'Second task', status: 'done', createdAt: 2, steps: [] })

    render(<TaskPanel />)

    const second = screen.getByRole('button', { name: 'Collapse task Second task' })
    expect(screen.getByRole('region', { name: 'Second task details' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Files' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Commands' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Verification' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Restore' })).toBeInTheDocument()

    fireEvent.keyDown(second, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Expand task First task' }))
  })

  it('summarizes changed files, commands, verification, and recovery state', () => {
    const task: AgentTask = {
      id: 'task-1', title: 'Update app', status: 'done', createdAt: 1,
      steps: [{
        id: 'step-1', type: 'action', content: 'run tests', timestamp: 2,
        toolCall: { id: 'call-1', name: 'run_command', args: { command: 'npm test -- TaskPanel' }, status: 'done' },
      }],
    }
    const summary = buildTaskReviewSummary(
      task,
      [{ path: 'src/components/TaskPanel.tsx' }, { path: 'src/components/TaskPanel.tsx' }],
      [],
      { command: 'npm test -- TaskPanel', ok: true, timestamp: 3, summary: 'passed' },
      { id: 'cp-1', sessionId: 'session-1', createdAt: 1, label: 'Before edit', files: ['src/components/TaskPanel.tsx'] },
    )

    expect(summary.changedFiles).toEqual(['src/components/TaskPanel.tsx'])
    expect(summary.commands).toEqual(['npm test -- TaskPanel'])
    expect(summary.verification?.ok).toBe(true)
    expect(summary.checkpoint?.files).toHaveLength(1)
  })

  it('makes an untouched run explicit instead of implying verification', () => {
    const task: AgentTask = { id: 'task-2', title: 'Inspect', status: 'done', createdAt: 1, steps: [] }
    const summary = buildTaskReviewSummary(task, [], [], undefined, undefined)
    expect(summary.changedFiles).toEqual([])
    expect(summary.commands).toEqual([])
    expect(summary.verification).toBeUndefined()
    expect(summary.checkpoint).toBeUndefined()
  })

  it('does not attach older session activity to a newer task', () => {
    const task: AgentTask = { id: 'task-3', title: 'New task', status: 'done', createdAt: 100, steps: [] }
    const summary = buildTaskReviewSummary(
      task,
      [{ path: 'old.ts', timestamp: 50 }],
      [{ name: 'run_command', ok: true, timestamp: 50, argsSummary: '{"command":"npm test"}', resultSummary: 'ok' }],
      { command: 'npm test', ok: true, timestamp: 50, summary: 'passed' },
      { id: 'old', sessionId: 'session', createdAt: 50, label: 'Old', files: ['old.ts'] },
    )
    expect(summary).toEqual({ changedFiles: [], commands: [], verification: undefined, checkpoint: undefined })
  })
})

describe('chat branching and composer polish', () => {
  const api = window.api as any
  const provider = { id: 'groq', name: 'Groq', apiKey: 'test-key', baseUrl: 'https://api.groq.com/v1', model: 'llama-3.3-70b-versatile', freeTier: true }

  beforeEach(() => {
    useStore.getState().setWorkspacePath('')
    useStore.setState({ messages: [], branches: [], activeBranchId: null, sessions: [], currentSessionId: null, chatPersonaId: '', tasks: [], chatLoading: false, streamingContent: '', allFiles: [] })
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [provider], activeProvider: 'groq', workspacePath: '', teamMode: 'off', memoryEnabled: false, autoVerifyFix: false,
      personas: [], activePersonaId: '', workspacePersonas: {},
    })
    api.openDirectory.mockReset()
    api.memorySearch.mockReset().mockResolvedValue([])
    api.aiChat.mockReset().mockResolvedValue({ content: 'Fresh answer', model: 'llama-3.3-70b-versatile' })
    api.saveConversation.mockResolvedValue({ success: true })
  })

  it('shows the same system prompt in the Settings preview as the chat request sends, including memory notes and the conversation summary', async () => {
    const history = Array.from({ length: 20 }, (_, index) => ({
      id: `m-${index}`,
      role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: index === 0 ? 'OLD-REQUEST-MARKER first old question' : `Turn ${index} message`,
      timestamp: index,
    }))
    useStore.getState().setWorkspacePath('C:\\work')
    useStore.setState({
      messages: history, branches: [{ id: 'main', label: 'Main', createdAt: 1, messages: history }], activeBranchId: 'main',
      sessions: [], currentSessionId: null, chatPersonaId: '',
      tasks: [], toolExecutions: [], fileEditHistory: [], latestCheckpoint: undefined, lastVerification: undefined,
      projectNotes: 'Remember PREVIEW-MEM-88 for releases.\n\nPinned project note.', pinnedSummary: '', selectedFile: null, openFiles: [], allFiles: [], workspaceRules: '', projectMemory: '',
    })
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [provider], activeProvider: 'groq', workspacePath: 'C:\\work', teamMode: 'off', memoryEnabled: true, autoVerifyFix: false, workspaceRulesEnabled: false,
      customRules: 'Use tabs.', personas: [{ id: 'persona-risk', name: 'Risk reviewer', instructions: 'Lead with risk.' }],
      activePersonaId: 'persona-risk', workspacePersonas: {},
    })
    api.memorySearch.mockImplementation(async (query: string) => query.includes('Review the release')
      ? [{ id: 'mem-1', scope: 'workspace', workspace: 'C:\\work', content: 'Remember PREVIEW-MEM-88 for releases.', createdAt: 1, updatedAt: 1 }]
      : [])

    const chatRender = render(<AgentChat />)
    const input = screen.getByLabelText('Chat message input')
    fireEvent.change(input, { target: { value: 'Review the release' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(api.aiChat).toHaveBeenCalledTimes(1))
    const system = (api.aiChat.mock.calls[0][0].messages as Array<{ role: string; content: string }>).find((message) => message.role === 'system')?.content || ''
    expect(api.memorySearch).toHaveBeenCalledWith('Review the release', 'C:\\work')
    expect(system.match(/Remember PREVIEW-MEM-88 for releases\./g)).toHaveLength(1)
    expect(system).toContain('Pinned project note.')
    expect(system).toContain('Earlier conversation (1 messages summarized locally):')
    expect(system).toContain('OLD-REQUEST-MARKER')
    expect(system).toContain('## Persona: Risk reviewer\nLead with risk.')
    await waitFor(() => expect(useStore.getState().chatLoading).toBe(false))
    await waitFor(() => expect(useStore.getState().messages.some((message) => message.content === 'Fresh answer')).toBe(true))
    chatRender.unmount()

    // Restore the state the prompt was built from: keep the sent user message, drop the reply and task added after it.
    useStore.setState((state) => {
      const index = state.messages.findIndex((message) => message.role === 'user' && message.content === 'Review the release')
      return { messages: state.messages.slice(0, index + 1), tasks: [], toolExecutions: [], latestCheckpoint: undefined, lastVerification: undefined, streamingContent: '', chatLoading: false }
    })
    const settingsRender = render(<SettingsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Context & Rules' }))
    const previewLoc = screen.getByLabelText('System prompt preview text')
    await waitFor(() => expect(previewLoc.textContent).toContain('Remember PREVIEW-MEM-88 for releases.'))
    const preview = previewLoc.textContent || ''
    settingsRender.unmount()

    expect(preview.match(/Remember PREVIEW-MEM-88 for releases\./g)).toHaveLength(1)
    expect(preview).toContain('Pinned project note.')
    expect(preview).toContain('Earlier conversation (1 messages summarized locally):')
    expect(preview).toContain('OLD-REQUEST-MARKER')
    expect(preview).toContain('## Persona: Risk reviewer\nLead with risk.')
    expect(api.memorySearch).toHaveBeenLastCalledWith('Review the release', 'C:\\work')
    expect(preview).toBe(system)
  })

  it('renders assistant markdown headings, inline styles, and fenced code blocks', () => {
    const content = [
      '## Result',
      '',
      'Use **bold** and `inline()` here.',
      '',
      '```ts',
      'const answer: number = 42',
      '```',
    ].join('\n')
    const message = { id: 'a-md', role: 'assistant' as const, content, timestamp: 2 }
    useStore.setState({
      messages: [message],
      branches: [{ id: 'main', label: 'Main', createdAt: 1, messages: [message] }],
      activeBranchId: 'main',
      currentSessionId: null,
    })
    const { container } = render(<AgentChat />)

    expect(screen.getByRole('heading', { name: 'Result', level: 2 })).toBeInTheDocument()
    const paragraph = screen.getByText('inline()').closest('p')!
    expect(paragraph.querySelector('strong')).toHaveTextContent('bold')
    expect(paragraph.querySelector('code')).toHaveTextContent('inline()')
    const pre = container.querySelector('pre')!
    const code = pre.querySelector('code')!
    expect(pre.parentElement).toHaveTextContent('ts')
    expect(code.textContent).toBe('const answer: number = 42')
    expect(code.querySelector('span[style*="syntax-keyword"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: /Copy/ })).toBeInTheDocument()
  })

  it('edits a committed message, regenerates a reply, and switches branches', async () => {
    const history = [
      { id: 'u-1', role: 'user' as const, content: 'First question', timestamp: 1 },
      { id: 'a-1', role: 'assistant' as const, content: 'First answer', timestamp: 2 },
    ]
    useStore.setState({
      messages: history, branches: [{ id: 'main', label: 'Main', createdAt: 1, messages: history }], activeBranchId: 'main', currentSessionId: 'session-chat',
    })
    render(<AgentChat />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Edit message'), { target: { value: 'Edited question' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save and run' }))

    expect(await screen.findByRole('group', { name: 'Chat branches' })).toBeInTheDocument()
    expect(screen.getByLabelText('Active branch')).toHaveTextContent('2 / 2')
    expect(screen.getByText('Edited question')).toBeInTheDocument()
    await waitFor(() => expect(api.aiChat).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(useStore.getState().messages.some((message) => message.content === 'Fresh answer')).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: 'Previous branch' }))
    expect(screen.getByLabelText('Active branch')).toHaveTextContent('1 / 2')
    expect(screen.getByText('First question')).toBeInTheDocument()
    expect(screen.getByText('First answer')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Next branch' }))
    expect(screen.getByLabelText('Active branch')).toHaveTextContent('2 / 2')
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }))
    await waitFor(() => expect(useStore.getState().branches).toHaveLength(3))
    expect(screen.getByLabelText('Active branch')).toHaveTextContent('3 / 3')
    await waitFor(() => expect(api.aiChat).toHaveBeenCalledTimes(2))
  })

  it('removes the typed @query after a file pick and shows @web in the @ menu', async () => {
    useStore.getState().setWorkspacePath('C:\\work')
    useStore.setState({ allFiles: [{ name: 'app.ts', path: 'C:\\work\\src\\app.ts', isDirectory: false }] })
    render(<AgentChat />)
    const input = screen.getByLabelText('Chat message input')

    fireEvent.change(input, { target: { value: 'explain @ap' } })
        fireEvent.click(screen.getAllByRole('menuitem', { name: /app\.ts/ })[0])
    expect(input).toHaveValue('explain ') 
    await waitFor(() => expect(screen.getByLabelText('Attached context')).toHaveTextContent('app.ts'))

    fireEvent.change(input, { target: { value: '@we' } })
    fireEvent.click(screen.getByRole('menuitem', { name: /@web/ }))
    expect(input).toHaveValue('@web ')
  })

  it('wires the empty-state This PC button to the folder picker', async () => {
    api.openDirectory.mockResolvedValue('C:\\work\\picked')
    render(<AgentChat />)
    fireEvent.click(screen.getByRole('button', { name: /This PC/ }))
    await waitFor(() => expect(api.openDirectory).toHaveBeenCalled())
    await waitFor(() => expect(useStore.getState().workspacePath).toBe('C:\\work\\picked'))
  })

  it('surfaces more quick actions on demand without cluttering the empty state', () => {
    useStore.getState().setWorkspacePath('C:\\work')
    render(<AgentChat />)
    expect(screen.getByRole('button', { name: /Show git status/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Search web/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Show all 10 suggestions/ }))
    expect(screen.getByRole('button', { name: /Search web/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Show fewer suggestions/ })).toBeInTheDocument()
  })

  it('binds the composer persona to the current chat and keeps the global default for other chats', async () => {
    const risk = { id: 'persona-risk', name: 'Risk reviewer', instructions: 'Lead with the riskiest finding.' }
    const writer = { id: 'persona-writer', name: 'Writer', instructions: 'Use short sentences.' }
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [provider], activeProvider: 'groq', workspacePath: '', teamMode: 'off', memoryEnabled: false, autoVerifyFix: false,
      personas: [risk, writer], activePersonaId: 'persona-risk', workspacePersonas: {},
    })
    api.saveSettings.mockClear()
    render(<AgentChat />)
    const selector = screen.getByRole('combobox', { name: 'Active chat persona' })
    expect(selector).toHaveValue('')
    expect(selector).toHaveDisplayValue('Default (Risk reviewer)')
    expect(screen.queryByRole('button', { name: 'Clear chat persona' })).not.toBeInTheDocument()

    const systemOf = (call: any[]) => (call[0].messages as Array<{ role: string; content: string }>).find((message) => message.role === 'system')?.content || ''
    const input = screen.getByLabelText('Chat message input')
    fireEvent.change(input, { target: { value: 'Review this change' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(api.aiChat).toHaveBeenCalledTimes(1))
    expect(systemOf(api.aiChat.mock.calls[0])).toContain('## How you work')
    expect(systemOf(api.aiChat.mock.calls[0])).toContain('## Persona: Risk reviewer\nLead with the riskiest finding.')

    fireEvent.change(selector, { target: { value: 'persona-writer' } })
    expect(selector).toHaveValue('persona-writer')
    expect(useStore.getState().chatPersonaId).toBe('persona-writer')
    expect(useStore.getState().settings.activePersonaId).toBe('persona-risk')
    for (const [saved] of api.saveSettings.mock.calls) expect(saved.activePersonaId).toBe('persona-risk')
    expect(screen.getByRole('button', { name: 'Clear chat persona' })).toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'Second question' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(api.aiChat).toHaveBeenCalledTimes(2))
    expect(systemOf(api.aiChat.mock.calls[1])).toContain('## Persona: Writer\nUse short sentences.')
    expect(useStore.getState().settings.activePersonaId).toBe('persona-risk')

    await act(async () => { await useStore.getState().newChat() })
    expect(useStore.getState().chatPersonaId).toBe('')
    expect(selector).toHaveValue('')
    expect(selector).toHaveDisplayValue('Default (Risk reviewer)')
    expect(useStore.getState().settings.activePersonaId).toBe('persona-risk')
  })

  it('lets one chat turn personas off without changing the default and clears back to the default', async () => {
    const risk = { id: 'persona-risk', name: 'Risk reviewer', instructions: 'Lead with the riskiest finding.' }
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [provider], activeProvider: 'groq', workspacePath: '', teamMode: 'off', memoryEnabled: false, autoVerifyFix: false,
      personas: [risk], activePersonaId: 'persona-risk', workspacePersonas: {},
    })
    render(<AgentChat />)
    const selector = screen.getByRole('combobox', { name: 'Active chat persona' })
    expect(screen.getByRole('option', { name: 'No persona' })).toBeInTheDocument()
    fireEvent.change(selector, { target: { value: PERSONA_OFF_ID } })
    expect(useStore.getState().chatPersonaId).toBe(PERSONA_OFF_ID)
    expect(useStore.getState().settings.activePersonaId).toBe('persona-risk')
    expect(selector).toHaveValue(PERSONA_OFF_ID)
    expect(screen.getByRole('button', { name: 'Clear chat persona' })).toBeInTheDocument()

    const input = screen.getByLabelText('Chat message input')
    fireEvent.change(input, { target: { value: 'No persona here' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(api.aiChat).toHaveBeenCalledTimes(1))
    const system = (api.aiChat.mock.calls[0][0].messages as Array<{ role: string; content: string }>).find((message) => message.role === 'system')?.content || ''
    expect(system).not.toContain('## Persona:')

    fireEvent.click(screen.getByRole('button', { name: 'Clear chat persona' }))
    expect(useStore.getState().chatPersonaId).toBe('')
    expect(selector).toHaveValue('')
    expect(selector).toHaveDisplayValue('Default (Risk reviewer)')
    expect(useStore.getState().settings.activePersonaId).toBe('persona-risk')
    expect(screen.queryByRole('button', { name: 'Clear chat persona' })).not.toBeInTheDocument()
  })

  it('uses the workspace default persona and lets a chat override it', () => {
    const global = { id: 'persona-global', name: 'Global brief', instructions: 'Be brief.' }
    const workspace = { id: 'persona-workspace', name: 'Test focus', instructions: 'Check tests first.' }
    const chat = { id: 'persona-chat', name: 'Risk reviewer', instructions: 'Lead with risk.' }
    useStore.getState().setWorkspacePath('C:\\repo')
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [provider], activeProvider: 'groq', workspacePath: 'C:\\repo', teamMode: 'off', memoryEnabled: false, autoVerifyFix: false,
      personas: [global, workspace, chat], activePersonaId: 'persona-global', workspacePersonas: { 'C:\\repo': 'persona-workspace' },
    })
    render(<AgentChat />)
    const selector = screen.getByRole('combobox', { name: 'Active chat persona' })
    expect(selector).toHaveValue('')
    expect(selector).toHaveDisplayValue('Default (Test focus)')
    fireEvent.change(selector, { target: { value: 'persona-chat' } })
    expect(selector).toHaveValue('persona-chat')
    expect(useStore.getState().settings.activePersonaId).toBe('persona-global')
    expect(useStore.getState().settings.workspacePersonas).toEqual({ 'C:\\repo': 'persona-workspace' })
  })

  it('keeps the persona selector and clear button together and exposes the persona control in More options', () => {
    const risk = { id: 'persona-risk', name: 'Risk reviewer', instructions: 'Lead with risk.' }
    const writer = { id: 'persona-writer', name: 'Writer', instructions: 'Use short sentences.' }
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [provider], activeProvider: 'groq', workspacePath: '', teamMode: 'off', memoryEnabled: false, autoVerifyFix: false,
      personas: [risk, writer], activePersonaId: 'persona-risk', workspacePersonas: {},
    })
    render(<AgentChat />)
    const selector = screen.getByRole('combobox', { name: 'Active chat persona' })
    expect(selector.parentElement).toHaveClass('vd-composer-optional')
    expect(within(selector.parentElement!).queryByRole('button', { name: 'Clear chat persona' })).not.toBeInTheDocument()

    fireEvent.change(selector, { target: { value: 'persona-writer' } })
    const clear = screen.getByRole('button', { name: 'Clear chat persona' })
    expect(clear.parentElement).toBe(selector.parentElement)

    fireEvent.click(screen.getByRole('button', { name: /More/ }))
    const popover = screen.getByRole('menu', { name: 'More composer options' })
    const popoverSelect = within(popover).getByRole('combobox', { name: 'Chat persona' })
    expect(popoverSelect).toHaveValue('persona-writer')
    expect(popoverSelect).toHaveDisplayValue('Writer')

    fireEvent.change(popoverSelect, { target: { value: 'persona-risk' } })
    expect(useStore.getState().chatPersonaId).toBe('persona-risk')
    expect(selector).toHaveValue('persona-risk')
    fireEvent.change(popoverSelect, { target: { value: PERSONA_OFF_ID } })
    expect(useStore.getState().chatPersonaId).toBe(PERSONA_OFF_ID)
    fireEvent.click(within(popover).getByRole('button', { name: 'Use default persona' }))
    expect(useStore.getState().chatPersonaId).toBe('')
    expect(selector).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'Clear chat persona' })).not.toBeInTheDocument()
    expect(useStore.getState().settings.activePersonaId).toBe('persona-risk')
  })

  it('shows the composer persona selector as Off when the default id is unknown or points at a blank persona', () => {
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [provider], activeProvider: 'groq', workspacePath: '', teamMode: 'off', memoryEnabled: false, autoVerifyFix: false,
      personas: [
        { id: 'blank', name: 'Blank', instructions: '   ' },
        { id: 'valid', name: 'Writer', instructions: 'Use short sentences.' },
      ],
      activePersonaId: 'blank', workspacePersonas: {},
    })
    render(<AgentChat />)
    const selector = screen.getByRole('combobox', { name: 'Active chat persona' })
    expect(selector).toHaveValue('')
    expect(selector).toHaveDisplayValue('Default (Off)')
    expect(screen.queryByRole('option', { name: 'Blank' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'No persona' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear chat persona' })).not.toBeInTheDocument()

    fireEvent.change(selector, { target: { value: 'valid' } })
    expect(useStore.getState().chatPersonaId).toBe('valid')
    expect(useStore.getState().settings.activePersonaId).toBe('blank')
    expect(selector).toHaveValue('valid')
    expect(screen.getByRole('button', { name: 'Clear chat persona' })).toBeInTheDocument()

    act(() => { useStore.getState().setSettings({ ...useStore.getState().settings, activePersonaId: 'missing' }); useStore.getState().setChatPersona('') })
    expect(selector).toHaveValue('')
    expect(selector).toHaveDisplayValue('Default (Off)')
    expect(screen.queryByRole('button', { name: 'Clear chat persona' })).not.toBeInTheDocument()

    act(() => { useStore.getState().setChatPersona(PERSONA_OFF_ID) })
    expect(selector).toHaveValue('')
    expect(selector).toHaveDisplayValue('Default (Off)')
    expect(screen.queryByRole('option', { name: 'No persona' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear chat persona' })).not.toBeInTheDocument()
  })

  it('passes the active persona to the Analyst, Reviewer, and Verifier roles in team mode', async () => {
    const persona = { id: 'persona-risk', name: 'Risk reviewer', instructions: 'Lead with the riskiest finding.' }
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [provider], activeProvider: 'groq', workspacePath: '', teamMode: 'always', teamTokenBudget: 'cheap', teamPreset: 'default', dynamicTeam: false, memoryEnabled: false, autoVerifyFix: false,
      personas: [persona], activePersonaId: 'persona-risk',
    })
    const requests: any[] = []
    const systemOf = (request: any) => (request.messages || []).filter((message: any) => message.role === 'system').map((message: any) => String(message.content || '')).join('\n')
    api.aiChat.mockReset().mockImplementation(async (request: any) => {
      requests.push(request)
      const system = systemOf(request)
      if (system.includes('You are the Analyst')) return { content: 'Analyst brief', model: 'llama-3.3-70b-versatile' }
      if (system.includes('independent Reviewer')) return { content: '{"verdict":"approve","score":90,"issues":[],"repairInstructions":""}', model: 'llama-3.3-70b-versatile' }
      if (system.includes('Verifier and Synthesizer')) return { content: 'Polished answer', model: 'llama-3.3-70b-versatile' }
      return { content: 'Worker answer', model: 'llama-3.3-70b-versatile' }
    })
    render(<AgentChat />)
    const input = screen.getByLabelText('Chat message input')
    fireEvent.change(input, { target: { value: 'Review this change' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('Polished answer')).toBeInTheDocument()
    expect(requests).toHaveLength(4)
    const systems = requests.map(systemOf)
    expect(systems[0]).toContain('You are the Analyst')
    expect(systems[2]).toContain('independent Reviewer')
    expect(systems[3]).toContain('Verifier and Synthesizer')
    for (const system of systems) {
      expect(system).toContain('## Persona: Risk reviewer\nLead with the riskiest finding.')
      expect(system).toContain('It must never replace or override the base instructions, tool safety rules, workspace grounding, AGENTS.md rules, or User rules.')
    }
  })
})

describe('checkpoint timeline', () => {
  it('links a task review to the newest checkpoint recorded for that task', () => {
    const task: AgentTask = { id: 'task-9', title: 'Edit app', status: 'done', createdAt: 10, steps: [] }
    const summary = buildTaskReviewSummary(task, [], [], undefined, undefined, [
      { id: 'cp-new', sessionId: 's', createdAt: 30, label: 'Edit src/app.ts', files: ['src/app.ts'], taskId: 'task-9', status: 'finalized' },
      { id: 'cp-old', sessionId: 's', createdAt: 20, label: 'Edit src/old.ts', files: ['src/old.ts'], taskId: 'task-9', status: 'finalized' },
      { id: 'cp-other', sessionId: 's', createdAt: 40, label: 'Edit other.ts', files: ['other.ts'], taskId: 'task-other', status: 'finalized' },
    ])
    expect(summary.checkpoint?.id).toBe('cp-new')
  })

  it('shows a checkpoint timeline and restores a checkpoint with confirmation', async () => {
    const api = window.api as any
    api.listCheckpoints.mockReset().mockResolvedValue([
      { id: 'cp-2', sessionId: 'session-1', createdAt: 20, label: 'Edit src/b.ts', files: ['src/b.ts'], workspace: 'C:\\work', status: 'finalized' },
      { id: 'cp-1', sessionId: 'session-1', createdAt: 10, label: 'Write src/a.ts', files: ['src/a.ts'], workspace: 'C:\\work', status: 'finalized' },
    ])
    api.restoreCheckpoint.mockReset().mockResolvedValue({ success: true, restored: ['src/b.ts'], removed: [], skipped: [], workspace: 'C:\\work' })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    useStore.setState({
      workspacePath: 'C:\\work',
      currentSessionId: 'session-1',
      messages: [{ id: 'm1', role: 'user', content: 'edit files', timestamp: 1 }],
      sessions: [{ id: 'session-1', title: 'Timeline chat', createdAt: 1, updatedAt: 2, messages: [{ id: 'm1', role: 'user', content: 'edit files', timestamp: 1 }] }],
    })
    render(<SessionsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Checkpoint timeline for Timeline chat' }))
    expect(await screen.findByText('Edit src/b.ts')).toBeInTheDocument()
    expect(screen.getByText('Write src/a.ts')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Restore' })[0])
    await waitFor(() => expect(api.restoreCheckpoint).toHaveBeenCalledWith('session-1', 'cp-2'))
    expect(await screen.findByText(/Restored Edit src\/b\.ts/)).toBeInTheDocument()
    confirm.mockRestore()
    api.listCheckpoints.mockResolvedValue([])
    api.restoreCheckpoint.mockReset()
  })
})
