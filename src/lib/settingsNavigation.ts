export const SETTINGS_PAGES = [
    'General', 'Appearance', 'Agents', 'Models', 'MCP', 'Connectors', 'Scheduled Tasks', 'Computer use', 'Tools & Approvals',
  'Context & Rules', 'Memory', 'Source Control', 'Browser & Network', 'Updates',
  'Privacy & Logs', 'Beta', 'Help/Docs',
] as const

export type SettingsPage = typeof SETTINGS_PAGES[number]

export type SettingsSearchItem = { page: SettingsPage; title: string; description: string }

export const SETTINGS_COMMANDS = [
  ['hunkReviewEnabled', 'Review hunks before applying edits', 'Source Control'],
  ['autoVerifyFix', 'Automatically verify fixes', 'Agents'],
  ['AGENTS.md', 'Workspace and repository rules', 'Context & Rules'],
  ['Personas', 'Named personas: default, workspace and per-chat persona', 'Context & Rules'],
  ['MCP servers', 'Manage, enable, test and inspect MCP servers', 'MCP'],
  ['Connectors', 'Curated SaaS MCP connectors and secure OAuth accounts', 'Connectors'],
  ['Scheduled tasks', 'Opt-in local schedules, run history, kill switch and rate cap', 'Scheduled Tasks'],
  ['command allowlist', 'Allowed commands for automatic runs', 'Tools & Approvals'],
  ['never-run list', 'Commands that are always blocked', 'Tools & Approvals'],
  ['Models, API keys and Ollama', 'Provider configuration and local models', 'Models'],
  ['Context indexing', 'Repository index and ignore rules', 'Context & Rules'],
  ['Memory', 'Opt-in local global and workspace notes with redaction', 'Memory'],
  ['Worktrees and PRs', 'Git worktrees and pull requests', 'Source Control'],
  ['Checkpoints', 'Restore points and checkpoint history', 'Source Control'],
  ['Update feed', 'Release updates and update checks', 'Updates'],
  ['Themes', 'Light, dark and system appearance', 'Appearance'],
  ['Redaction and audit log', 'Privacy redaction and audit events', 'Privacy & Logs'],
  ['Export', 'Export conversations and audit data', 'Privacy & Logs'],
].map(([title, description, page]) => ({
  id: `setting-${String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  label: String(title), description: String(description), category: `Settings · ${String(page)}`, icon: '⚙️',
}))

/** Offline Help > Settings guide, kept alongside the settings definition inventory. */
export const SETTINGS_GUIDE: SettingsSearchItem[] = ([
  ['General', 'Account, layout, notifications, startup and data sharing'],
  ['Appearance', 'Theme, density, zoom and editor layout'],
  ['Agents', 'Submission, model defaults, approvals and verification'],
  ['Models', 'Providers, API keys, model catalog and Ollama'],
  ['MCP', 'MCP enablement, server lifecycle, testing and output'],
  ['Connectors', 'Curated SaaS connectors, OAuth accounts and per-tool approvals'],
  ['Scheduled Tasks', 'Create, pause, run and review local schedules; missed runs are never replayed'],
  ['Computer use', 'Opt-in desktop actions with approvals, emergency stop and action log'],
  ['Tools & Approvals', 'Run mode, allowlist, never-run and file protections'],
  ['Context & Rules', 'AGENTS.md, indexing, ignore files and workspace rules'],
  ['Personas', 'Named personas: global default, workspace persona and per-chat choice', 'Context & Rules'],
  ['Source Control', 'Git, branches, worktrees, pull requests and checkpoints'],
  ['Browser & Network', 'Browser automation, network compatibility and diagnostics'],
  ['Updates', 'Update channel, release feed and update checks'],
  ['Privacy & Logs', 'Redaction, audit log, diagnostics and exports'],
  ['Beta', 'Opt-in experimental features'],
  ['Help/Docs', 'Offline help, diagnostics and documentation links'],
] as Array<[string, string, SettingsPage?]>).map(([page, description, settingsPage]) => ({ page: settingsPage || (page as SettingsPage), title: page, description }))

export function searchSettings<T extends SettingsSearchItem>(items: T[], query: string): T[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return items
  return items.filter((item) => {
    const haystack = `${item.page} ${item.title} ${item.description}`.toLocaleLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}
