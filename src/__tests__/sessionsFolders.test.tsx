/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Chat folder and pin UI (#90): sidebar sections, menus, drag and drop, search,
 * folder delete modes, and the read-only banner for a corrupt folder store.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import SessionsPanel from '../components/SessionsPanel'
import { useStore, sortSessions, sortFolders } from '../store'
import type { ChatFolder, ChatSession } from '../types'

const api = window.api as unknown as Record<string, ReturnType<typeof vi.fn>>

const session = (id: string, title: string, extra: Partial<ChatSession> = {}): ChatSession => ({
  id,
  title,
  createdAt: 1000,
  updatedAt: 2000,
  messages: [
    { id: `${id}-u`, role: 'user', content: `Question in ${title}`, timestamp: 1000 },
    { id: `${id}-a`, role: 'assistant', content: `Answer for ${title}`, timestamp: 1500 },
  ],
  ...extra,
})

const folder = (id: string, name: string, extra: Partial<ChatFolder> = {}): ChatFolder => ({
  id, name, createdAt: 100, pinned: false, ...extra,
})

beforeEach(() => {
  vi.clearAllMocks()
  useStore.setState({
    sessions: [], currentSessionId: null, folders: [], foldersReadOnly: false, foldersError: '',
    workspacePath: '', tasks: [], lastVerification: undefined, selectedFile: null, latestCheckpoint: undefined,
    messages: [], branches: [], activeBranchId: null,
  })
  api.createConversationFolder.mockImplementation(async (input: { name: string } | string) => ({
    folder: folder('folder-created', typeof input === 'string' ? input.trim() : input.name.trim()),
  }))
  api.renameConversationFolder.mockImplementation(async (id: string, name: string) => ({ folder: folder(id, name.trim()) }))
  api.deleteConversationFolder.mockResolvedValue({ success: true, folderId: 'folder-work', mode: 'keep-chats', conversationIds: [] })
  api.moveConversation.mockResolvedValue({ success: true })
  api.pinConversation.mockResolvedValue({ success: true })
  api.pinConversationFolder.mockResolvedValue({ success: true })
})

describe('folder and pin ordering', () => {
  it('sorts pinned chats by pin time first and folders pinned first', () => {
    const sessions = [
      session('a', 'A', { updatedAt: 9000 }),
      session('b', 'B', { pinned: true, pinnedAt: 100, updatedAt: 10 }),
      session('c', 'C', { pinned: true, pinnedAt: 500, updatedAt: 20 }),
    ]
    expect(sortSessions(sessions).map((item) => item.id)).toEqual(['c', 'b', 'a'])
    const folders = [folder('f1', 'Zeta'), folder('f2', 'Alpha', { pinned: true }), folder('f3', 'Beta', { pinned: true })]
    expect(sortFolders(folders).map((item) => item.id)).toEqual(['f2', 'f3', 'f1'])
  })
})

describe('SessionsPanel folders (#90)', () => {
  it('shows Pinned, then folders (pinned first), then No folder, and empty folders say No chats', () => {
    useStore.setState({
      sessions: [
        session('s-pin', 'Pinned chat', { pinned: true, pinnedAt: 5000, folderId: 'folder-work' }),
        session('s-work', 'Work chat', { folderId: 'folder-work' }),
        session('s-loose', 'Loose chat'),
      ],
      folders: [folder('folder-zeta', 'Zeta'), folder('folder-work', 'Work', { pinned: true })],
    })
    render(<SessionsPanel />)

    const pinned = screen.getByRole('region', { name: 'Pinned chats' }).parentElement!
    expect(within(pinned).getByText('Pinned chat')).toBeInTheDocument()

    // Pinned folder "Work" comes before the unpinned "Zeta".
    const folderSections = screen.getAllByRole('region', { name: /^Folder / })
    expect(folderSections.map((section) => section.getAttribute('aria-label'))).toEqual(['Folder Work', 'Folder Zeta'])
    expect(within(screen.getByRole('region', { name: 'Folder Work' })).getByText('Work chat')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Folder Zeta' })).getByText('No chats')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'No folder' })).getByText('Loose chat')).toBeInTheDocument()
    // A pinned chat is shown only in the Pinned section, not repeated in its folder.
    expect(within(screen.getByRole('region', { name: 'Folder Work' })).queryByText('Pinned chat')).not.toBeInTheDocument()
  })

  it('creates a folder from the New folder dialog and reports duplicate names', async () => {
    useStore.setState({ sessions: [session('s1', 'Chat one')] })
    render(<SessionsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    const dialog = screen.getByRole('dialog', { name: 'New folder' })
    const input = within(dialog).getByLabelText('Folder name')
    fireEvent.change(input, { target: { value: '  Work  ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(api.createConversationFolder).toHaveBeenCalledWith({ name: '  Work  ' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New folder' })).not.toBeInTheDocument())
    expect(useStore.getState().folders.map((item) => item.name)).toEqual(['Work'])
    expect(screen.getByRole('region', { name: 'Folder Work' })).toBeInTheDocument()

    api.createConversationFolder.mockResolvedValueOnce({ error: 'A folder with this name already exists.' })
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    const second = screen.getByRole('dialog', { name: 'New folder' })
    fireEvent.change(within(second).getByLabelText('Folder name'), { target: { value: 'work' } })
    fireEvent.click(within(second).getByRole('button', { name: 'Create' }))
    expect(await within(second).findByRole('alert')).toHaveTextContent('A folder with this name already exists.')
    expect(screen.getByRole('dialog', { name: 'New folder' })).toBeInTheDocument()
  })

  it('renames and pins folders from the folder menu', async () => {
    useStore.setState({ folders: [folder('folder-work', 'Work'), folder('folder-home', 'Home')] })
    render(<SessionsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Folder actions for Work' }))
    const menu = screen.getByRole('menu', { name: 'Actions for folder Work' })
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Pin folder' }))
    await waitFor(() => expect(api.pinConversationFolder).toHaveBeenCalledWith('folder-work', true))
    expect(useStore.getState().folders[0]).toMatchObject({ id: 'folder-work', pinned: true })

    fireEvent.click(screen.getByRole('button', { name: 'Folder actions for Work' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for folder Work' })).getByRole('menuitem', { name: 'Rename' }))
    const dialog = screen.getByRole('dialog', { name: 'Rename folder Work' })
    fireEvent.change(within(dialog).getByLabelText('Folder name'), { target: { value: 'Projects' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.renameConversationFolder).toHaveBeenCalledWith('folder-work', 'Projects'))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Folder Projects' })).toBeInTheDocument())
  })

  it('pins and unpins a chat from its kebab menu, and the raw update path uses pinConversation', async () => {
    useStore.setState({ sessions: [session('s1', 'Chat one', { updatedAt: 1000 }), session('s2', 'Chat two', { updatedAt: 2000 })] })
    render(<SessionsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Chat one' }))
    const menu = screen.getByRole('menu', { name: 'Actions for Chat one' })
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Pin' }))
    await waitFor(() => expect(api.pinConversation).toHaveBeenCalledWith('s1', true))
    expect(useStore.getState().sessions[0]).toMatchObject({ id: 's1', pinned: true })
    expect(screen.getByRole('region', { name: 'Pinned chats' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Chat one' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for Chat one' })).getByRole('menuitem', { name: 'Unpin' }))
    await waitFor(() => expect(api.pinConversation).toHaveBeenCalledWith('s1', false))
    expect(useStore.getState().sessions.find((item) => item.id === 's1')?.pinned).toBe(false)
  })

  it('moves a chat to a folder and back to No folder from the chat menu (keyboard-accessible)', async () => {
    useStore.setState({
      sessions: [session('s1', 'Chat one'), session('s2', 'Chat two', { folderId: 'folder-work' })],
      folders: [folder('folder-work', 'Work')],
    })
    render(<SessionsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Chat one' }))
    const menu = screen.getByRole('menu', { name: 'Actions for Chat one' })
    const group = within(menu).getByRole('group', { name: 'Move to folder' })
    fireEvent.click(within(group).getByRole('menuitem', { name: 'Move to Work' }))
    await waitFor(() => expect(api.moveConversation).toHaveBeenCalledWith('s1', 'folder-work'))
    expect(useStore.getState().sessions.find((item) => item.id === 's1')?.folderId).toBe('folder-work')
    expect(within(screen.getByRole('region', { name: 'Folder Work' })).getByText('Chat one')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Chat two' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for Chat two' })).getByRole('menuitem', { name: 'Move to No folder' }))
    await waitFor(() => expect(api.moveConversation).toHaveBeenCalledWith('s2', null))
    expect(useStore.getState().sessions.find((item) => item.id === 's2')?.folderId).toBeNull()
  })

  it('moves a chat by dragging it onto a folder and onto No folder', async () => {
    useStore.setState({ sessions: [session('s1', 'Draggable chat')], folders: [folder('folder-work', 'Work')] })
    render(<SessionsPanel />)
    const card = screen.getByText('Draggable chat').closest('[data-session-id]') as HTMLElement
    const target = screen.getByRole('region', { name: 'Folder Work' })
    const data = new Map<string, string>()
    const dataTransfer = {
      setData: (type: string, value: string) => { data.set(type, value) },
      getData: (type: string) => data.get(type) || '',
      effectAllowed: 'move',
    }
    fireEvent.dragStart(card, { dataTransfer })
    fireEvent.dragOver(target, { dataTransfer })
    fireEvent.drop(target, { dataTransfer })
    await waitFor(() => expect(api.moveConversation).toHaveBeenCalledWith('s1', 'folder-work'))
    expect(useStore.getState().sessions.find((item) => item.id === 's1')?.folderId).toBe('folder-work')

    fireEvent.dragStart(card, { dataTransfer })
    fireEvent.drop(screen.getByRole('region', { name: 'No folder' }), { dataTransfer })
    await waitFor(() => expect(api.moveConversation).toHaveBeenCalledWith('s1', null))
  })

  it('opens the chat actions menu on right-click', () => {
    useStore.setState({ sessions: [session('s1', 'Right click chat')], folders: [folder('folder-work', 'Work')] })
    render(<SessionsPanel />)
    const card = screen.getByText('Right click chat').closest('[data-session-id]') as HTMLElement
    fireEvent.contextMenu(card, { clientX: 40, clientY: 60 })
    const menu = screen.getByRole('menu', { name: 'Actions for Right click chat' })
    expect(within(menu).getByRole('menuitem', { name: 'Pin' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Move to Work' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'New folder…' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument()
  })

  it('creates a folder from the chat menu and moves the chat into it', async () => {
    useStore.setState({ sessions: [session('s1', 'Chat to file')] })
    render(<SessionsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Chat to file' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for Chat to file' })).getByRole('menuitem', { name: 'New folder…' }))
    const dialog = screen.getByRole('dialog', { name: 'New folder' })
    fireEvent.change(within(dialog).getByLabelText('Folder name'), { target: { value: 'Receipts' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(api.moveConversation).toHaveBeenCalledWith('s1', 'folder-created'))
    expect(useStore.getState().sessions[0].folderId).toBe('folder-created')
  })

  it('searches across folders and pins and shows the folder name for each hit', () => {
    useStore.setState({
      sessions: [
        session('s-pin', 'Deploy checklist', { pinned: true, pinnedAt: 100, folderId: 'folder-work' }),
        session('s-work', 'Work notes', { folderId: 'folder-work' }),
        session('s-loose', 'Loose deploy notes'),
      ],
      folders: [folder('folder-work', 'Work')],
    })
    render(<SessionsPanel />)
    fireEvent.change(screen.getByLabelText('Search saved chats'), { target: { value: 'deploy' } })
    const hits = screen.getByLabelText('Search results across folders')
    const hitCards = within(hits).getAllByText(/deploy/i)
    expect(hitCards.length).toBeGreaterThanOrEqual(1)
    expect(within(hits).getByTestId('search-folder-s-pin')).toHaveTextContent('Work')
    expect(within(hits).getByTestId('search-folder-s-pin')).toBeInTheDocument()
    expect(within(hits).getByTestId('search-folder-s-loose')).toHaveTextContent('No folder')
    expect(within(hits).queryByText('Work notes')).not.toBeInTheDocument()
    // Pins stay visible in search hits.
    expect(within(hits).getAllByText('Pinned').length).toBeGreaterThanOrEqual(1)
    // Search can find chats by folder name as well.
    fireEvent.change(screen.getByLabelText('Search saved chats'), { target: { value: 'work' } })
    expect(within(screen.getByLabelText('Search results across folders')).getByText('Work notes')).toBeInTheDocument()
  })

  it('deletes a folder and keeps its chats in No folder by default', async () => {
    useStore.setState({
      sessions: [session('s1', 'Chat inside', { folderId: 'folder-work' })],
      folders: [folder('folder-work', 'Work')],
    })
    api.deleteConversationFolder.mockResolvedValueOnce({ success: true, folderId: 'folder-work', mode: 'keep-chats', conversationIds: ['s1'] })
    render(<SessionsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Folder actions for Work' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for folder Work' })).getByRole('menuitem', { name: 'Delete' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete folder Work' })
    expect(within(dialog).getByText(/moves its 1 chat to “No folder”/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete folder and keep chats' }))
    await waitFor(() => expect(api.deleteConversationFolder).toHaveBeenCalledWith('folder-work', 'keep-chats'))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Folder Work' })).not.toBeInTheDocument())
    expect(useStore.getState().sessions[0].folderId).toBeNull()
    expect(within(screen.getByRole('region', { name: 'No folder' })).getByText('Chat inside')).toBeInTheDocument()
  })

  it('deletes a folder with its chats only after a second explicit confirm', async () => {
    useStore.setState({
      sessions: [session('s1', 'Chat doomed', { folderId: 'folder-work' }), session('s2', 'Chat safe')],
      folders: [folder('folder-work', 'Work')],
    })
    api.deleteConversationFolder.mockResolvedValueOnce({ success: true, folderId: 'folder-work', mode: 'delete-chats', conversationIds: ['s1'] })
    render(<SessionsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Folder actions for Work' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for folder Work' })).getByRole('menuitem', { name: 'Delete' }))
    const first = screen.getByRole('dialog', { name: 'Delete folder Work' })
    fireEvent.click(within(first).getByRole('button', { name: 'Delete folder and its chats' }))
    // Nothing is deleted until the second confirm.
    expect(api.deleteConversationFolder).not.toHaveBeenCalled()
    const confirm = screen.getByRole('dialog', { name: 'Delete folder Work' })
    expect(within(confirm).getByText(/This deletes folder “Work” and 1 chat\. This cannot be undone\./)).toBeInTheDocument()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete folder and chats' }))
    await waitFor(() => expect(api.deleteConversationFolder).toHaveBeenCalledWith('folder-work', 'delete-chats'))
    await waitFor(() => expect(screen.queryByText('Chat doomed')).not.toBeInTheDocument())
    expect(screen.getByText('Chat safe')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Folder Work' })).not.toBeInTheDocument()
  })

  it('shows a read-only error banner when the folder store is unreadable and disables folder changes', async () => {
    useStore.setState({
      sessions: [session('s1', 'Still readable')],
      folders: [], foldersReadOnly: true,
      foldersError: 'The folder store file is not valid JSON. Folder changes are disabled to protect your data.',
    })
    render(<SessionsPanel />)
    expect(screen.getByTestId('folder-store-error')).toHaveTextContent('Folder changes are disabled to protect your data.')
    expect(screen.getByRole('button', { name: 'New folder' })).toBeDisabled()
    expect(screen.getByText('Still readable')).toBeInTheDocument()
  })

  it('loads folders from the main process and keeps the read-only state', async () => {
    api.listConversationFolders.mockResolvedValueOnce({ schemaVersion: 2, folders: [folder('folder-b', 'Beta'), folder('folder-a', 'Alpha', { pinned: true })], readOnly: false, migratedFromV1: true })
    await useStore.getState().loadFolders()
    expect(useStore.getState().folders.map((item) => item.id)).toEqual(['folder-a', 'folder-b'])
    expect(useStore.getState().foldersReadOnly).toBe(false)

    api.listConversationFolders.mockResolvedValueOnce({ schemaVersion: 2, folders: [], readOnly: true, error: 'The folder store version (99) is not supported.' })
    await useStore.getState().loadFolders()
    expect(useStore.getState().foldersReadOnly).toBe(true)
    expect(useStore.getState().foldersError).toContain('not supported')
  })
})
