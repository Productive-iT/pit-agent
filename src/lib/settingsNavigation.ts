export const SETTINGS_PAGES = [
  'General', 'Appearance', 'Agents', 'Models', 'MCP', 'Tools & Approvals',
  'Context & Rules', 'Source Control', 'Browser & Network', 'Updates',
  'Privacy & Logs', 'Beta', 'Help/Docs',
] as const

export type SettingsPage = typeof SETTINGS_PAGES[number]

export type SettingsSearchItem = { page: SettingsPage; title: string; description: string }

export const SETTINGS_COMMANDS = [
  ['hunkReviewEnabled', 'Review hunks before applying edits', 'Agents'],
  ['autoVerifyFix', 'Automatically verify fixes', 'Agents'],
  ['AGENTS.md', 'Workspace and repository rules', 'Context & Rules'],
  ['MCP servers', 'Manage, enable, test and inspect MCP servers', 'MCP'],
  ['command allowlist', 'Allowed commands for automatic runs', 'Tools & Approvals'],
  ['never-run list', 'Commands that are always blocked', 'Tools & Approvals'],
  ['Models, API keys and Ollama', 'Provider configuration and local models', 'Models'],
  ['Context indexing', 'Repository index and ignore rules', 'Context & Rules'],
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

export function searchSettings<T extends SettingsSearchItem>(items: T[], query: string): T[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return items
  return items.filter((item) => {
    const haystack = `${item.page} ${item.title} ${item.description}`.toLocaleLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}
