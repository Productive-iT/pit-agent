/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Side-by-side model compare UI (#91): setting gate, picker with hard max 3,
 * remote confirm gate, live panes, Stop all, and picking a winner.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react'
import AgentChat from '../components/AgentChat'
import SettingsPanel from '../components/SettingsPanel'
import { useStore } from '../store'
import type { CompareStreamEvent } from '../lib/modelCompare'
import type { Settings } from '../types'

const api = window.api as unknown as Record<string, ReturnType<typeof vi.fn>>

const providers = [
  { id: 'ollama', name: 'Ollama', apiKey: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'alpha', models: ['alpha', 'alpha-mini'] },
  { id: 'lmstudio', name: 'LM Studio', apiKey: 'lm-studio', baseUrl: 'http://127.0.0.1:1234/v1', model: 'beta', models: ['beta'] },
  { id: 'llamacpp', name: 'llama.cpp', apiKey: 'llama-cpp', baseUrl: 'http://127.0.0.1:8080/v1', model: 'gamma', models: ['gamma'] },
  { id: 'groq', name: 'Groq', apiKey: '', hasKey: true, baseUrl: 'https://api.groq.com/openai/v1', model: 'remote-one', models: ['remote-one'] },
  { id: 'custom_openai', name: 'Custom', apiKey: 'custom-secret', baseUrl: 'https://custom.example.test/v1', model: 'mystery', models: ['mystery'] },
]

let streamListeners: Array<(event: CompareStreamEvent) => void> = []

function emitStream(event: CompareStreamEvent) {
  act(() => {
    for (const listener of [...streamListeners]) listener(event)
  })
}

const baseSettings = (over: Partial<Settings> = {}): Settings => ({
  ...useStore.getState().settings,
  providers: providers as Settings['providers'], activeProvider: 'ollama', workspacePath: '', teamMode: 'off', memoryEnabled: false, autoVerifyFix: false,
  personas: [], activePersonaId: '', workspacePersonas: {},
  modelCompareEnabled: true,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  streamListeners = []
  useStore.setState({
    messages: [], branches: [], activeBranchId: null, sessions: [], currentSessionId: null, chatPersonaId: '',
    tasks: [], chatLoading: false, streamingContent: '', allFiles: [], folders: [],
    toolExecutions: [], fileEditHistory: [], latestCheckpoint: undefined, lastVerification: undefined,
    projectNotes: '', pinnedSummary: '', selectedFile: null, openFiles: [], workspaceRules: '', projectMemory: '',
  })
  useStore.getState().setSettings(baseSettings())
  api.onCompareStream.mockImplementation((cb: (event: CompareStreamEvent) => void) => {
    streamListeners.push(cb)
    return () => { streamListeners = streamListeners.filter((item) => item !== cb) }
  })
  api.aiCompareStart.mockReset().mockResolvedValue({
    compareId: 'cmp-1',
    streams: [
      { streamIndex: 0, providerId: 'ollama', model: 'alpha', local: true },
      { streamIndex: 1, providerId: 'lmstudio', model: 'beta', local: true },
    ],
  })
  api.aiCompareCancel.mockReset().mockResolvedValue({ success: true })
  api.saveSettings.mockResolvedValue({ success: true })
  api.saveConversation.mockResolvedValue({ success: true, id: 'session-compare', updatedAt: 1 })
  api.listConversations.mockResolvedValue([])
  api.listConversationFolders.mockResolvedValue({ schemaVersion: 2, folders: [], readOnly: false, migratedFromV1: false })
  api.aiListModels.mockResolvedValue([])
})

describe('model compare setting and picker (#91)', () => {
  it('hides Compare while the setting is off and shows it only after enabling the Settings row', async () => {
    useStore.getState().setSettings(baseSettings({ modelCompareEnabled: false }))
    const chat = render(<AgentChat />)
    expect(screen.queryByTestId('compare-button')).not.toBeInTheDocument()
    chat.unmount()

    const settingsRender = render(<SettingsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Models' }))
    const toggle = screen.getByRole('checkbox', { name: 'Model compare' })
    expect(toggle).not.toBeChecked()
    await act(async () => fireEvent.click(toggle))
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ modelCompareEnabled: true })))
    settingsRender.unmount()

    act(() => { useStore.getState().setSettings(baseSettings({ modelCompareEnabled: true })) })
    render(<AgentChat />)
    expect(screen.getByTestId('compare-button')).toBeInTheDocument()
  })

  it('opens a picker with 2-3 models and disables extra models at the hard max of 3', async () => {
    render(<AgentChat />)
    fireEvent.change(screen.getByLabelText('Chat message input'), { target: { value: 'Compare this prompt' } })
    fireEvent.click(screen.getByTestId('compare-button'))
    const picker = await screen.findByTestId('compare-picker')
    expect(screen.getByRole('button', { name: 'Compare' })).toBeDisabled()

    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Compare with Ollama · alpha' }))
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Compare with LM Studio · beta' }))
    expect(screen.getByRole('button', { name: 'Compare' })).toBeEnabled()
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Compare with llama.cpp · gamma' }))
    const fourth = within(picker).getByRole('checkbox', { name: 'Compare with Ollama · alpha-mini' })
    expect(fourth).toBeDisabled()
    expect(within(picker).getAllByRole('checkbox').filter((box) => (box as HTMLInputElement).checked)).toHaveLength(3)
  })

  it('asks once before any remote model and sends nothing when the confirmation is cancelled', async () => {
    render(<AgentChat />)
    fireEvent.change(screen.getByLabelText('Chat message input'), { target: { value: 'Compare remote' } })
    fireEvent.click(screen.getByTestId('compare-button'))
    const picker = await screen.findByTestId('compare-picker')
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Compare with Ollama · alpha' }))
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Compare with Custom · mystery' }))
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))

    const confirm = await screen.findByTestId('compare-confirm')
    expect(confirm.textContent).toContain('Custom · mystery')
    expect(confirm.textContent).toContain('unknown')
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByTestId('compare-confirm')).not.toBeInTheDocument())
    expect(api.aiCompareStart).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    const confirmAgain = await screen.findByTestId('compare-confirm')
    fireEvent.click(within(confirmAgain).getByRole('button', { name: 'Send to remote models' }))
    await waitFor(() => expect(api.aiCompareStart).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'Compare remote', confirmedRemote: true,
      models: [{ providerId: 'ollama', model: 'alpha' }, { providerId: 'custom_openai', model: 'mystery' }],
    })))
  })
})

describe('model compare panes and winner (#91)', () => {
  async function startLocalCompare() {
    render(<AgentChat />)
    fireEvent.change(screen.getByLabelText('Chat message input'), { target: { value: 'Compare this prompt' } })
    fireEvent.click(screen.getByTestId('compare-button'))
    const picker = await screen.findByTestId('compare-picker')
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Compare with Ollama · alpha' }))
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Compare with LM Studio · beta' }))
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    await screen.findByTestId('compare-panes')
    await waitFor(() => expect(api.aiCompareStart).toHaveBeenCalledTimes(1))
  }

  it('streams panes with latency, tokens and cost; picking a winner saves the message, record and model switch', async () => {
    await startLocalCompare()
    expect(api.aiCompareStart.mock.calls[0][0]).toMatchObject({
      prompt: 'Compare this prompt',
      models: [{ providerId: 'ollama', model: 'alpha' }, { providerId: 'lmstudio', model: 'beta' }],
      confirmedRemote: false,
    })
    const pane0 = screen.getByTestId('compare-pane-0')
    const pane1 = screen.getByTestId('compare-pane-1')
    emitStream({ compareId: 'cmp-1', streamIndex: 0, providerId: 'ollama', model: 'alpha', type: 'chunk', text: 'Alpha ' })
    emitStream({ compareId: 'cmp-1', streamIndex: 1, providerId: 'lmstudio', model: 'beta', type: 'chunk', text: 'Beta ' })
    expect(pane0.textContent).toContain('Alpha ')
    expect(pane1.textContent).toContain('Beta ')
    emitStream({ compareId: 'cmp-1', streamIndex: 0, providerId: 'ollama', model: 'alpha', type: 'done', text: 'Alpha answer', firstTokenMs: 12, totalMs: 60, inputTokens: 100, outputTokens: 20 })
    emitStream({ compareId: 'cmp-1', streamIndex: 1, providerId: 'lmstudio', model: 'beta', type: 'done', text: 'Beta answer', firstTokenMs: 20, totalMs: 44, inputTokens: 100, outputTokens: 30 })

    await waitFor(() => expect(pane0.getAttribute('data-status')).toBe('done'))
    await waitFor(() => expect(pane1.getAttribute('data-status')).toBe('done'))
    expect(pane0.textContent).toContain('First token: 12 ms')
    expect(pane0.textContent).toContain('Total: 60 ms')
    expect(pane0.textContent).toContain('Tokens: 100 in / 20 out')
    // Ollama (local) has no pricing in this test setup, LM Studio neither: cost shows unknown when absent.
    expect(pane0.textContent).toMatch(/Cost: (\$[\d.]+|unknown)/)
    expect(screen.queryByTestId('compare-stop-all')).not.toBeInTheDocument()

    await act(async () => { fireEvent.click(screen.getByTestId('compare-use-1')) })
    await waitFor(() => expect(screen.queryByTestId('compare-panes')).not.toBeInTheDocument())

    const state = useStore.getState()
    expect(state.settings.activeProvider).toBe('lmstudio')
    expect(state.settings.providers.find((provider) => provider.id === 'lmstudio')?.model).toBe('beta')
    expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ activeProvider: 'lmstudio' }))
    const userMessage = state.messages.find((message) => message.role === 'user')
    const assistantMessage = state.messages.find((message) => message.role === 'assistant')
    expect(userMessage?.content).toContain('Compare this prompt')
    expect(assistantMessage?.content).toBe('Beta answer')
    expect(assistantMessage?.compared).toHaveLength(2)
    expect(assistantMessage?.compared?.find((reply) => reply.winner)).toMatchObject({ providerId: 'lmstudio', model: 'beta', content: 'Beta answer' })
    expect(assistantMessage?.compared?.find((reply) => !reply.winner)).toMatchObject({ providerId: 'ollama', model: 'alpha', content: 'Alpha answer' })
    expect(state.messages.filter((message) => message.role === 'assistant')).toHaveLength(1)

    await waitFor(() => expect(api.saveConversation).toHaveBeenCalled())
    const saved = api.saveConversation.mock.calls[api.saveConversation.mock.calls.length - 1][0]
    const savedAssistant = saved.messages.find((message: any) => message.role === 'assistant')
    expect(savedAssistant.content).toBe('Beta answer')
    expect(savedAssistant.compared).toHaveLength(2)

    const record = screen.getByTestId('compared-record')
    expect(record.tagName).toBe('DETAILS')
    expect(record.textContent).toContain('Compared 2 models · used LM Studio · beta')
    expect(record.textContent).toContain('Alpha answer')
    expect(record.textContent).toContain('Ollama · alpha')
    expect(within(record).getAllByText(/Used/).length).toBeGreaterThan(0)
  })

  it('Stop all cancels the running compare, keeps partial text, and hides Use this for an empty stopped pane', async () => {
    await startLocalCompare()
    emitStream({ compareId: 'cmp-1', streamIndex: 0, providerId: 'ollama', model: 'alpha', type: 'chunk', text: 'Partial ' })
    fireEvent.click(screen.getByTestId('compare-stop-all'))
    await waitFor(() => expect(api.aiCompareCancel).toHaveBeenCalledWith('cmp-1'))
    emitStream({ compareId: 'cmp-1', streamIndex: 0, providerId: 'ollama', model: 'alpha', type: 'cancelled', text: 'Partial ', totalMs: 30 })
    emitStream({ compareId: 'cmp-1', streamIndex: 1, providerId: 'lmstudio', model: 'beta', type: 'cancelled', text: '', totalMs: 30 })
    await waitFor(() => expect(screen.getByTestId('compare-pane-0').getAttribute('data-status')).toBe('cancelled'))
    expect(screen.getByTestId('compare-pane-0').textContent).toContain('Stopped')
    expect(screen.getByTestId('compare-pane-0').textContent).toContain('Partial')
    expect(screen.getByTestId('compare-use-0')).toBeEnabled()
    expect(screen.queryByTestId('compare-use-1')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Stop alpha' })).not.toBeInTheDocument()
    expect(useStore.getState().messages).toHaveLength(0)
  })

  it('per-pane Stop aborts only that pane, shows Stopped with partial text, and Use this works on it', async () => {
    await startLocalCompare()
    emitStream({ compareId: 'cmp-1', streamIndex: 0, providerId: 'ollama', model: 'alpha', type: 'chunk', text: 'Alpha partial ' })
    emitStream({ compareId: 'cmp-1', streamIndex: 1, providerId: 'lmstudio', model: 'beta', type: 'chunk', text: 'Beta partial ' })
    const stopAlpha = await screen.findByRole('button', { name: 'Stop alpha' })
    expect(screen.getByRole('button', { name: 'Stop beta' })).toBeInTheDocument()
    expect(screen.getByTestId('compare-stop-all')).toBeInTheDocument()

    await act(async () => { fireEvent.click(stopAlpha) })
    await waitFor(() => expect(api.aiCompareCancel).toHaveBeenCalledWith('cmp-1', 0))
    expect(api.aiCompareCancel).toHaveBeenCalledTimes(1)

    emitStream({ compareId: 'cmp-1', streamIndex: 0, providerId: 'ollama', model: 'alpha', type: 'cancelled', text: 'Alpha partial ', totalMs: 40 })
    emitStream({ compareId: 'cmp-1', streamIndex: 1, providerId: 'lmstudio', model: 'beta', type: 'chunk', text: 'more ' })
    await waitFor(() => expect(screen.getByTestId('compare-pane-0').getAttribute('data-status')).toBe('cancelled'))
    expect(screen.getByTestId('compare-pane-0').textContent).toContain('Stopped')
    expect(screen.getByTestId('compare-pane-0').textContent).toContain('Alpha partial')
    expect(screen.getByTestId('compare-pane-1').getAttribute('data-status')).toBe('streaming')
    expect(screen.getByTestId('compare-pane-1').textContent).toContain('Beta partial more')
    expect(screen.queryByRole('button', { name: 'Stop alpha' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop beta' })).toBeInTheDocument()
    expect(screen.getByTestId('compare-use-0')).toBeEnabled()
    expect(screen.queryByTestId('compare-use-1')).not.toBeInTheDocument()

    await act(async () => { fireEvent.click(screen.getByTestId('compare-use-0')) })
    await waitFor(() => expect(screen.queryByTestId('compare-panes')).not.toBeInTheDocument())
    const state = useStore.getState()
    const assistant = state.messages.find((message) => message.role === 'assistant')
    expect(assistant?.content).toBe('Alpha partial ')
    expect(assistant?.compared).toHaveLength(2)
    expect(assistant?.compared?.find((reply) => reply.winner)).toMatchObject({ providerId: 'ollama', model: 'alpha', content: 'Alpha partial ', status: 'cancelled' })
    expect(assistant?.compared?.find((reply) => !reply.winner)).toMatchObject({ providerId: 'lmstudio', model: 'beta', status: 'cancelled' })
    expect(state.settings.activeProvider).toBe('ollama')
  })

  it('shows an error in one pane while the other finishes, and keeps the failed pane out of Use this', async () => {
    await startLocalCompare()
    emitStream({ compareId: 'cmp-1', streamIndex: 0, providerId: 'ollama', model: 'alpha', type: 'error', error: 'API error (500): server exploded', totalMs: 15 })
    emitStream({ compareId: 'cmp-1', streamIndex: 1, providerId: 'lmstudio', model: 'beta', type: 'done', text: 'Beta answer', firstTokenMs: 8, totalMs: 20, inputTokens: 40, outputTokens: 10 })
    await waitFor(() => expect(screen.getByTestId('compare-pane-0').getAttribute('data-status')).toBe('error'))
    expect(screen.getByTestId('compare-pane-0').textContent).toContain('API error (500)')
    expect((screen.getByTestId('compare-pane-0').querySelector('.vd-compare-pane-body') as HTMLElement).style.color).toBe('var(--error)')
    expect(screen.queryByTestId('compare-use-0')).not.toBeInTheDocument()
    expect(screen.getByTestId('compare-use-1')).toBeEnabled()
  })
})
