/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/** Composer @-mention behavior tests (#89). */
import { describe, it, expect, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useStore } from '../store'
import AgentChat from '../components/AgentChat'
import { mentionId, type ContextMentionRequest, type ResolvedContextMention } from '../lib/contextMentions'

describe('chat @-mentions', () => {
  const api = window.api as any
  const provider = { id: 'groq', name: 'Groq', apiKey: 'test-key', baseUrl: 'https://api.groq.com/v1', model: 'llama-3.3-70b-versatile', freeTier: true }

  function resolved(request: ContextMentionRequest, content = `[${request.kind}] body`): ResolvedContextMention {
    const name = request.kind === 'symbol' ? request.symbol || 'symbol' : request.kind === 'codebase' ? 'codebase' : request.kind === 'diff' ? (request.scope === 'staged' ? 'Staged diff' : request.scope === 'file' ? `${request.path} (diff)` : 'Working tree diff') : String(request.path || 'context').split(/[\\/]/).pop() || 'context'
    return {
      id: mentionId(request),
      kind: request.kind,
      name,
      relativePath: request.path || request.symbol || request.kind,
      tokens: 12,
      trimmed: false,
      content,
      request,
    }
  }

  beforeEach(() => {
    useStore.getState().setWorkspacePath('C:\\work')
    useStore.setState({
      messages: [], branches: [], activeBranchId: null, sessions: [], currentSessionId: null, tasks: [], chatLoading: false, streamingContent: '',
      allFiles: [
        { name: 'src', path: 'C:\\work\\src', isDirectory: true },
        { name: 'app.ts', path: 'C:\\work\\src\\app.ts', isDirectory: false },
        { name: 'README.md', path: 'C:\\work\\README.md', isDirectory: false },
      ],
    })
    useStore.getState().setSettings({
      ...useStore.getState().settings,
      providers: [provider], activeProvider: 'groq', workspacePath: 'C:\\work', teamMode: 'off', memoryEnabled: false, autoVerifyFix: false,
      personas: [], activePersonaId: '', workspacePersonas: {}, semanticIndexEnabled: false,
    })
    api.aiChat.mockReset().mockResolvedValue({ content: 'Fresh answer', model: 'llama-3.3-70b-versatile' })
    api.saveConversation.mockResolvedValue({ success: true })
    api.memorySearch.mockReset().mockResolvedValue([])
    api.gitStatus.mockReset().mockResolvedValue({
      branch: 'main', tracking: '', ahead: 0, behind: 0,
      staged: ['src/app.ts'], modified: ['src/app.ts'], not_added: [], deleted: [], renamed: [], isClean: false,
    })
    api.gitIsRepo.mockReset().mockResolvedValue(true)
    api.contextMentionSymbols.mockReset().mockResolvedValue({ symbols: [{ symbol: 'greet', path: 'src/app.ts', line: 1 }] })
    api.semanticIndexStatus.mockReset().mockResolvedValue({ state: 'off', root: '', files: 0, maxMb: 200 })
    api.onSemanticIndexStatus.mockReset().mockReturnValue(() => {})
    api.resolveContextMentions.mockReset().mockImplementation(async (payload: { mentions: ContextMentionRequest[] }) => {
      const mentions = (payload.mentions || []).map((request) => resolved(request))
      const totalTokens = mentions.reduce((sum, mention) => sum + mention.tokens, 0)
      return { ok: true, mentions, totalTokens, budgetTokens: 12000, blocked: false }
    })
  })

  function openAtMenu(value = '@') {
    const input = screen.getByLabelText('Chat message input')
    fireEvent.change(input, { target: { value } })
    return input
  }

  it('opens the @ menu grouped by kind and selects file, folder, symbol and diff mentions as chips', async () => {
    render(<AgentChat />)
    openAtMenu('@')
    const menu = screen.getByRole('menu', { name: 'Add to chat' })
    await within(menu).findByText('Symbols', {}, { timeout: 4000 })
    expect(within(menu).getByText('Files')).toBeInTheDocument()
    expect(within(menu).getByText('Folders')).toBeInTheDocument()
    expect(within(menu).getByText('Documents')).toBeInTheDocument()
    expect(within(menu).getByText('Git diff')).toBeInTheDocument()
    expect(within(menu).getByText('Working tree diff')).toBeInTheDocument()
    expect(within(menu).getByText('Staged diff')).toBeInTheDocument()

    fireEvent.click(within(menu).getByRole('menuitem', { name: /^src\/app\.ts C:/ }))
    await waitFor(() => expect(screen.getByLabelText('Attached context')).toHaveTextContent('app.ts'), { timeout: 4000 })

    openAtMenu('@src')
    fireEvent.click(within(screen.getByRole('menu', { name: 'Add to chat' })).getByRole('menuitem', { name: /src Folder tree listing/ }))
    await waitFor(() => expect(screen.getByLabelText('Attached context')).toHaveTextContent('~12 tok'))

    openAtMenu('@gre')
    fireEvent.click(within(screen.getByRole('menu', { name: 'Add to chat' })).getByRole('menuitem', { name: /greet/ }))
    await waitFor(() => expect(screen.getByLabelText('Attached context')).toHaveTextContent('greet'))
    expect(api.resolveContextMentions).toHaveBeenCalledWith(expect.objectContaining({
      mentions: expect.arrayContaining([expect.objectContaining({ kind: 'symbol', symbol: 'greet', path: expect.stringMatching(/^C:[\\/]work[\\/]src[\\/]app\.ts$/), line: 1 })]),
    }))

    openAtMenu('@wor')
    fireEvent.click(within(screen.getByRole('menu', { name: 'Add to chat' })).getByRole('menuitem', { name: /Working tree diff/ }))
    await waitFor(() => expect(screen.getByLabelText('Attached context')).toHaveTextContent('Working tree diff'))
    expect(screen.getByLabelText('Attached context')).toHaveTextContent('diff')

    const chips = within(screen.getByLabelText('Attached context'))
    expect(chips.getAllByRole('button')).toHaveLength(4)
  })

  it('removes a chip and resolves again without that mention', async () => {
    render(<AgentChat />)
    openAtMenu('@app')
    fireEvent.click(within(screen.getByRole('menu', { name: 'Add to chat' })).getByRole('menuitem', { name: /^src\/app\.ts C:/ }))
    await waitFor(() => expect(screen.getByLabelText('Attached context')).toHaveTextContent('app.ts'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove mention app.ts' }))
    await waitFor(() => expect(screen.queryByLabelText('Attached context')).not.toBeInTheDocument())
  })

  it('shows a trimmed chip note over budget and blocks send when it still does not fit', async () => {
    api.resolveContextMentions.mockImplementationOnce(async (payload: { mentions: ContextMentionRequest[] }) => ({
      ok: true,
      mentions: (payload.mentions || []).map((request) => ({ ...resolved(request), trimmed: true, tokens: 100 })),
      totalTokens: 100, budgetTokens: 100, blocked: false,
    }))
    render(<AgentChat />)
    openAtMenu('@app')
    fireEvent.click(within(screen.getByRole('menu', { name: 'Add to chat' })).getByRole('menuitem', { name: /^src\/app\.ts C:/ }))
    await waitFor(() => expect(screen.getByTestId('mention-trimmed')).toHaveTextContent('trimmed'))

    api.resolveContextMentions.mockImplementation(async (payload: { mentions: ContextMentionRequest[] }) => ({
      ok: true,
      mentions: (payload.mentions || []).map((request) => ({ ...resolved(request), trimmed: true, tokens: 120 })),
      totalTokens: 120, budgetTokens: 100, blocked: true,
      message: 'Attached context is 120 tokens, over the 100-token mention budget. Remove a mention or raise the mention budget in Settings.',
    }))
    const input = screen.getByLabelText('Chat message input')
    fireEvent.change(input, { target: { value: 'explain app' } })
    fireEvent.click(screen.getByRole('button', { name: '➤' }))
    await waitFor(() => expect(screen.getByTestId('mention-error')).toHaveTextContent('over the 100-token mention budget'))
    expect(api.aiChat).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '➤' })).toBeDisabled()
  })

  it('surfaces a rejected outside-root or excluded mention instead of adding a chip', async () => {
    api.resolveContextMentions.mockResolvedValueOnce({ ok: false, error: 'Blocked mention: excluded files (.env, keys, certificates, SSH/cloud credentials, secret files) cannot be attached.' })
    render(<AgentChat />)
    openAtMenu('@app')
    fireEvent.click(within(screen.getByRole('menu', { name: 'Add to chat' })).getByRole('menuitem', { name: /^src\/app\.ts C:/ }))
    await waitFor(() => expect(screen.getByTestId('mention-error')).toHaveTextContent(/excluded files/))
    expect(screen.queryByLabelText('Attached context')).not.toBeInTheDocument()

    api.resolveContextMentions.mockResolvedValueOnce({ ok: false, error: 'Blocked mention: the path is outside the open workspace.' })
    openAtMenu('@README')
    fireEvent.click(within(screen.getByRole('menu', { name: 'Add to chat' })).getByRole('menuitem', { name: /README\.md/ }))
    await waitFor(() => expect(screen.getByTestId('mention-error')).toHaveTextContent(/outside the open workspace/))
    expect(screen.queryByLabelText('Attached context')).not.toBeInTheDocument()
  })

  it('hides @codebase while the semantic index is off and offers it when enabled and ready', async () => {
    const view = render(<AgentChat />)
    openAtMenu('@')
    let menu = screen.getByRole('menu', { name: 'Add to chat' })
    expect(within(menu).getByRole('menuitem', { name: /@web/ })).toBeInTheDocument()
    openAtMenu('@code')
    menu = screen.getByRole('menu', { name: 'Add to chat' })
    expect(within(menu).queryByRole('menuitem', { name: /codebase/ })).not.toBeInTheDocument()
    view.unmount()

    api.semanticIndexStatus.mockResolvedValue({ state: 'ready', root: 'C:\\work', files: 4, maxMb: 200, chunks: 8, bytes: 1024 })
    useStore.getState().setSettings({ ...useStore.getState().settings, semanticIndexEnabled: true })
    render(<AgentChat />)
    await waitFor(() => expect(api.semanticIndexStatus).toHaveBeenCalled())
    openAtMenu('@codebase')
    menu = screen.getByRole('menu', { name: 'Add to chat' })
    const item = await within(menu).findByRole('menuitem', { name: /codebase/ }, { timeout: 4000 })
    fireEvent.click(item)
    await waitFor(() => expect(screen.getByLabelText('Attached context')).toHaveTextContent('codebase'))
    expect(api.resolveContextMentions).toHaveBeenLastCalledWith(expect.objectContaining({
      mentions: [expect.objectContaining({ kind: 'codebase' })],
    }))
  })

  it('does not offer .env in the @ menu', () => {
    useStore.setState({ allFiles: [...useStore.getState().allFiles, { name: '.env', path: 'C:\\work\\.env', isDirectory: false }] })
    render(<AgentChat />)
    openAtMenu('@')
    const menu = screen.getByRole('menu', { name: 'Add to chat' })
    expect(within(menu).queryByText(/\.env/)).not.toBeInTheDocument()
  })
})
