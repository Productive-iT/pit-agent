import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../store'
import { mergeLayoutPreferences } from '../lib/layoutPersistence'
import { FILE_FILTER_DEBOUNCE_MS, MAX_FILE_RESULTS } from '../lib/paletteSearch'
import CommandPalette from './CommandPalette'

const workspaceFiles = [
  { name: 'README.md', path: 'C:/workspace/README.md', isDirectory: false },
  { name: 'main.ts', path: 'C:/workspace/src/main.ts', isDirectory: false },
  { name: 'agentPrompt.ts', path: 'C:/workspace/src/lib/agentPrompt.ts', isDirectory: false },
  { name: 'outside.ts', path: 'C:/other/outside.ts', isDirectory: false },
  { name: 'src', path: 'C:/workspace/src', isDirectory: true },
]

function resetStore(patch: Record<string, unknown> = {}) {
  useStore.setState({
    showCommandPalette: false,
    paletteMode: 'commands',
    workspacePath: 'C:/workspace',
    allFiles: workspaceFiles,
    recentFiles: [],
    selectedFile: null,
    openFiles: [],
    editorSplit: 'none',
    paneFiles: { primary: null, secondary: null },
    activePane: 'primary',
    activePanel: 'chat',
    ...patch,
  })
}

describe('CommandPalette quick-open and command palette (#84)', () => {
  beforeEach(() => {
    resetStore()
  })

  afterEach(() => {
    vi.useRealTimers()
    window.api.windowRole = 'main'
  })

  it('opens quick-open on Ctrl+P, commands on Ctrl+Shift+P, and toggles on Ctrl+K', () => {
    render(<CommandPalette />)

    fireEvent.keyDown(window, { key: 'p', ctrlKey: true })
    expect(useStore.getState().showCommandPalette).toBe(true)
    expect(useStore.getState().paletteMode).toBe('files')
    expect(screen.getByRole('dialog', { name: 'Quick open' })).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(useStore.getState().showCommandPalette).toBe(false)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(useStore.getState().showCommandPalette).toBe(true)
    expect(useStore.getState().paletteMode).toBe('commands')
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(useStore.getState().showCommandPalette).toBe(false)

    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    expect(useStore.getState().showCommandPalette).toBe(true)
    expect(useStore.getState().paletteMode).toBe('commands')
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()
  })

  it('filters workspace files with fuzzy matching after a 100 ms debounce', () => {
    vi.useFakeTimers()
    render(<CommandPalette />)
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true })
    const input = screen.getByRole('combobox', { name: 'Search files' })

    // "mn" is not a substring of main.ts, but it is a fuzzy subsequence match.
    fireEvent.change(input, { target: { value: 'mn' } })
    expect(screen.getByRole('option', { name: /README\.md/ })).toBeInTheDocument()

    act(() => { vi.advanceTimersByTime(FILE_FILTER_DEBOUNCE_MS) })
    expect(screen.getByRole('option', { name: /main\.ts/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /README\.md/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /agentPrompt\.ts/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /outside\.ts/ })).not.toBeInTheDocument()
  })

  it('lists only workspace roots and boosts recent files to the top', () => {
    vi.useFakeTimers()
    render(<CommandPalette />)
    act(() => { useStore.getState().recordRecentFile('C:/workspace/src/lib/agentPrompt.ts') })
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true })

    const all = screen.getAllByRole('option')
    expect(all[0]).toHaveAccessibleName(/agentPrompt\.ts/)
    expect(all.some((option) => /outside\.ts/.test(option.textContent || ''))).toBe(false)
    expect(all.some((option) => option.getAttribute('aria-setsize') === null)).toBe(false)

    const input = screen.getByRole('combobox', { name: 'Search files' })
    fireEvent.change(input, { target: { value: 'ts' } })
    act(() => { vi.advanceTimersByTime(FILE_FILTER_DEBOUNCE_MS) })
    const filtered = screen.getAllByRole('option')
    expect(filtered[0]).toHaveAccessibleName(/agentPrompt\.ts/)
    expect(filtered.length).toBe(2)
  })

  it('caps and virtualizes large workspace trees', () => {
    const large = Array.from({ length: 400 }, (_, index) => ({
      name: `file-${index}.ts`,
      path: `C:/workspace/src/file-${index}.ts`,
      isDirectory: false,
    }))
    resetStore({ allFiles: large })
    render(<CommandPalette />)
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true })

    const listbox = screen.getByRole('listbox', { name: 'Workspace files' })
    expect(listbox).toBeInTheDocument()
    const options = within(listbox).getAllByRole('option')
    expect(options.length).toBeLessThan(MAX_FILE_RESULTS)
    expect(options[0]).toHaveAttribute('aria-setsize', String(MAX_FILE_RESULTS))
    expect(options[0]).toHaveAttribute('aria-posinset', '1')
  })

  it('selects a file with Enter and records it as recent', () => {
    vi.useFakeTimers()
    render(<CommandPalette />)
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true })
    const input = screen.getByRole('combobox', { name: 'Search files' })
    fireEvent.change(input, { target: { value: 'main' } })
    act(() => { vi.advanceTimersByTime(FILE_FILTER_DEBOUNCE_MS) })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(useStore.getState().selectedFile).toBe('C:/workspace/src/main.ts')
    expect(useStore.getState().openFiles).toContain('C:/workspace/src/main.ts')
    expect(useStore.getState().recentFiles[0]).toBe('C:/workspace/src/main.ts')
    expect(useStore.getState().showCommandPalette).toBe(false)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('selects a command with Enter and dispatches its action', () => {
    const save = vi.fn()
    window.addEventListener('vd:code-save', save)
    render(<CommandPalette />)
    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    const input = screen.getByRole('combobox', { name: 'Search commands' })

    fireEvent.change(input, { target: { value: 'show git status' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useStore.getState().activePanel).toBe('git')
    expect(useStore.getState().showCommandPalette).toBe(false)

    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    const nextInput = screen.getByRole('combobox', { name: 'Search commands' })
    fireEvent.change(nextInput, { target: { value: 'save file' } })
    fireEvent.keyDown(nextInput, { key: 'Enter' })
    expect(save).toHaveBeenCalledTimes(1)
    window.removeEventListener('vd:code-save', save)

    const before = useStore.getState().settings.layout
    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    const sidebarInput = screen.getByRole('combobox', { name: 'Search commands' })
    fireEvent.change(sidebarInput, { target: { value: 'toggle sidebar' } })
    fireEvent.keyDown(sidebarInput, { key: 'Enter' })
    const after = useStore.getState().settings.layout
    expect(after?.sidebarCollapsed).toBe(!before?.sidebarCollapsed)
  })

  it('closes on Escape and returns focus to the previous element', () => {
    render(
      <>
        <button type="button">Trigger</button>
        <CommandPalette />
      </>,
    )
    const trigger = screen.getByRole('button', { name: 'Trigger' })
    trigger.focus()
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true })
    const input = screen.getByRole('combobox', { name: 'Search files' })
    expect(document.activeElement).toBe(input)

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(useStore.getState().showCommandPalette).toBe(false)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(trigger)
  })

  it('exposes dialog, combobox, and listbox roles with an active option in both modes', () => {
    render(<CommandPalette />)

    fireEvent.keyDown(window, { key: 'p', ctrlKey: true })
    const fileDialog = screen.getByRole('dialog', { name: 'Quick open' })
    const fileInput = within(fileDialog).getByRole('combobox', { name: 'Search files' })
    expect(fileInput).toHaveAttribute('aria-expanded', 'true')
    expect(fileInput).toHaveAttribute('aria-controls', 'vd-palette-listbox')
    expect(fileInput).toHaveAttribute('aria-autocomplete', 'list')
    expect(fileInput).toHaveAttribute('aria-activedescendant', 'vd-palette-option-0')
    expect(within(fileDialog).getByRole('listbox', { name: 'Workspace files' })).toBeInTheDocument()
    expect(within(fileDialog).getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(fileInput, { key: 'ArrowDown' })
    expect(fileInput).toHaveAttribute('aria-activedescendant', 'vd-palette-option-1')

    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    const commandDialog = screen.getByRole('dialog', { name: 'Command palette' })
    const commandInput = within(commandDialog).getByRole('combobox', { name: 'Search commands' })
    expect(commandInput).toHaveAttribute('aria-activedescendant', 'vd-palette-option-0')
    expect(within(commandDialog).getByRole('listbox', { name: 'Commands' })).toBeInTheDocument()
    expect(within(commandDialog).getByRole('option', { name: /Save File/ })).toBeInTheDocument()
    expect(within(commandDialog).getByText('Ctrl+S')).toBeInTheDocument()

    fireEvent.keyDown(commandInput, { key: 'Tab' })
    expect(useStore.getState().paletteMode).toBe('files')
    expect(screen.getByRole('dialog', { name: 'Quick open' })).toBeInTheDocument()
  })

  it('opens the terminal panel from the palette in the agent window', () => {
    vi.mocked(window.api.saveSettings).mockClear()
    window.api.windowRole = 'main'
    useStore.setState({
      settings: {
        ...useStore.getState().settings,
        layout: mergeLayoutPreferences(useStore.getState().settings.layout, { surface: 'agent', rightPanelTab: 'browser', launcherCollapsed: true }),
      },
    })
    render(<CommandPalette />)
    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    fireEvent.click(screen.getByRole('option', { name: /Toggle Terminal/ }))

    const layout = useStore.getState().settings.layout
    expect(layout?.rightPanelTab).toBe('terminal')
    expect(layout?.launcherCollapsed).toBe(false)
    expect(window.api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({
      layout: expect.objectContaining({ rightPanelTab: 'terminal', launcherCollapsed: false }),
    }))
    expect(useStore.getState().showCommandPalette).toBe(false)
  })

  it('flips terminalCollapsed from the palette in the IDE window', () => {
    vi.mocked(window.api.saveSettings).mockClear()
    window.api.windowRole = 'ide'
    useStore.setState({
      settings: {
        ...useStore.getState().settings,
        layout: mergeLayoutPreferences(useStore.getState().settings.layout, { surface: 'code', terminalCollapsed: false }),
      },
    })
    render(<CommandPalette />)
    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    fireEvent.click(screen.getByRole('option', { name: /Toggle Terminal/ }))

    const layout = useStore.getState().settings.layout
    expect(layout?.terminalCollapsed).toBe(true)
    expect(window.api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({
      layout: expect.objectContaining({ terminalCollapsed: true }),
    }))
    expect(useStore.getState().showCommandPalette).toBe(false)
  })

  it('runs Split Right, Split Down, and Close Split from the command palette (#85)', () => {
    const file = 'C:/workspace/src/main.ts'
    resetStore({
      selectedFile: file,
      openFiles: [file],
      openTabs: { [file]: { content: '', savedContent: '', savedVersionId: 0, currentVersionId: 0, savedAltVersionId: null } },
      paneFiles: { primary: file, secondary: null },
    })
    render(<CommandPalette />)

    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    const input = screen.getByRole('combobox', { name: 'Search commands' })
    fireEvent.change(input, { target: { value: 'split right' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useStore.getState().editorSplit).toBe('horizontal')
    expect(useStore.getState().paneFiles).toEqual({ primary: file, secondary: file })
    expect(useStore.getState().activePane).toBe('secondary')
    expect(useStore.getState().showCommandPalette).toBe(false)

    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    const downInput = screen.getByRole('combobox', { name: 'Search commands' })
    fireEvent.change(downInput, { target: { value: 'split down' } })
    fireEvent.keyDown(downInput, { key: 'Enter' })
    expect(useStore.getState().editorSplit).toBe('vertical')
    expect(useStore.getState().paneFiles).toEqual({ primary: file, secondary: file })

    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    const closeInput = screen.getByRole('combobox', { name: 'Search commands' })
    fireEvent.change(closeInput, { target: { value: 'close split' } })
    fireEvent.keyDown(closeInput, { key: 'Enter' })
    expect(useStore.getState().editorSplit).toBe('none')
    expect(useStore.getState().paneFiles).toEqual({ primary: file, secondary: null })
    expect(useStore.getState().activePane).toBe('primary')
  })
})
