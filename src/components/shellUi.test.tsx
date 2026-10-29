import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import AppMenuBar from './AppMenuBar'

describe('agent shell menus', () => {
  it('exposes Cursor-style file and view commands with shortcuts', () => {
    render(<AppMenuBar onNewChat={vi.fn()} onOpenFolder={vi.fn()} onCommandPalette={vi.fn()} onToggleSidebar={vi.fn()} onToggleTerminal={vi.fn()} onSettings={vi.fn()} onHelp={vi.fn()} onOpenIde={vi.fn()} />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'File' }))
    expect(screen.getByRole('menuitem', { name: 'New Agent' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'New Terminal' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'View' }))
    expect(screen.getByRole('menuitem', { name: 'Changes' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Reset Zoom' })).toBeInTheDocument()
  })
})
