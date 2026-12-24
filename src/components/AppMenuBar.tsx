import { useEffect, useRef, useState } from 'react'

type MenuAction = { label: string; action: () => void; shortcut?: string }
type AppMenuBarProps = {
  onNewChat: () => void
  onOpenFolder: () => void
  onCommandPalette: () => void
  onToggleSidebar: () => void
  onToggleTerminal: () => void
  onSettings: () => void
  onHelp: () => void
  onOpenIde: () => void
  onSetPanel?: (panel: 'files' | 'git') => void
  onToggleStatusBar?: () => void
  onZoom?: (direction: 'in' | 'out' | 'reset') => void
  onExit?: () => void
}

export default function AppMenuBar(props: AppMenuBarProps) {
  const [open, setOpen] = useState<string | null>(null)
  const ref = useRef<HTMLElement>(null)
  const menus: Record<string, MenuAction[]> = {
    File: [
      { label: 'New Agent', action: props.onNewChat, shortcut: 'Ctrl+N' },
      { label: 'Open Folder…', action: props.onOpenFolder, shortcut: 'Ctrl+O' },
      { label: 'New Terminal', action: props.onToggleTerminal, shortcut: 'Ctrl+Shift+`' },
      { label: 'Exit', action: props.onExit || (() => window.close()) },
    ],
    Edit: [{ label: 'Command palette', action: props.onCommandPalette, shortcut: 'Ctrl+K' }, { label: 'Edit selection with AI', action: () => window.dispatchEvent(new Event('vd:code-selection-edit')), shortcut: 'Ctrl+K in editor' }, { label: 'Keyboard shortcuts', action: props.onHelp, shortcut: 'Ctrl+Shift+/' }],
    View: [
      { label: 'Changes', action: () => props.onSetPanel?.('git'), shortcut: 'Ctrl+E' },
      { label: 'Files', action: () => props.onSetPanel?.('files'), shortcut: 'Ctrl+G' },
      { label: 'Terminal', action: props.onToggleTerminal, shortcut: 'Ctrl+J' },
      { label: 'Toggle terminal', action: props.onToggleTerminal },
      { label: 'Status Bar', action: props.onToggleStatusBar || (() => undefined) },
      { label: 'Zoom In', action: () => props.onZoom?.('in'), shortcut: 'Ctrl+=' },
      { label: 'Zoom Out', action: () => props.onZoom?.('out'), shortcut: 'Ctrl+-' },
      { label: 'Reset Zoom', action: () => props.onZoom?.('reset'), shortcut: 'Ctrl+0' },
      { label: 'Open IDE window', action: props.onOpenIde }, { label: 'Toggle sidebar', action: props.onToggleSidebar },
    ],
    Help: [
      { label: 'Getting started', action: props.onHelp }, { label: 'Keyboard shortcuts', action: props.onHelp, shortcut: 'Ctrl+Shift+/' },
      { label: 'Settings guide', action: props.onHelp }, { label: 'MCP setup', action: props.onHelp }, { label: 'Approvals and safety', action: props.onHelp },
      { label: 'Updates', action: props.onHelp }, { label: 'Troubleshooting', action: props.onHelp }, { label: 'Report an issue', action: props.onHelp }, { label: 'About', action: props.onHelp },
      { label: 'Settings', action: props.onSettings, shortcut: 'Ctrl+,' },
    ],
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(null) }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const run = (action: () => void) => { setOpen(null); action() }

  return (
    <nav ref={ref} className="top-menus" role="menubar" aria-label="Application menu">
      {Object.entries(menus).map(([label, actions]) => <div className="vd-app-menu" key={label}>
        <button role="menuitem" aria-haspopup="menu" aria-expanded={open === label} onClick={() => setOpen((current) => current === label ? null : label)}>{label}</button>
        {open === label && <div className="vd-app-menu-popup" role="menu" aria-label={`${label} menu`}>
          {actions.map((item) => <button key={item.label} role="menuitem" aria-label={item.label === 'Open Folder…' ? 'Open folder…' : item.label} onClick={() => run(item.action)}><span>{item.label}</span>{item.shortcut && <kbd aria-hidden="true">{item.shortcut}</kbd>}</button>)}
        </div>}
      </div>)}
    </nav>
  )
}
