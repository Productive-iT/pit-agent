export type ConnectorAuthType = 'none' | 'oauth2.1-pkce' | 'api-key'
export type ConnectorTransport = 'stdio' | 'http' | 'sse'

export interface ConnectorCatalogEntry {
  id: string
  name: string
  icon: string
  description: string
  installCommand: string
  authType: ConnectorAuthType
  transport: ConnectorTransport
  verified: boolean
  writeTools?: string[]
}

export const CONNECTOR_CATALOG: ConnectorCatalogEntry[] = [
  { id: 'github', name: 'GitHub', icon: '◈', description: 'Repositories, issues and pull requests.', installCommand: 'npx -y @modelcontextprotocol/server-github', authType: 'oauth2.1-pkce', transport: 'http', verified: true, writeTools: ['create_issue', 'create_pull_request'] },
  { id: 'google', name: 'Google Workspace', icon: 'G', description: 'Gmail, Drive, Sheets and Calendar.', installCommand: 'Configure an OAuth MCP server URL', authType: 'oauth2.1-pkce', transport: 'http', verified: true, writeTools: ['send_email', 'write_sheet', 'create_event'] },
  { id: 'slack', name: 'Slack', icon: 'S', description: 'Search and collaborate in Slack.', installCommand: 'Configure an OAuth MCP server URL', authType: 'oauth2.1-pkce', transport: 'http', verified: false, writeTools: ['post_message'] },
  { id: 'notion', name: 'Notion', icon: 'N', description: 'Read and update Notion pages.', installCommand: 'Configure an OAuth MCP server URL', authType: 'oauth2.1-pkce', transport: 'http', verified: false, writeTools: ['update_page'] },
  { id: 'filesystem', name: 'Filesystem', icon: '▣', description: 'Read files from an explicitly selected workspace.', installCommand: 'npx -y @modelcontextprotocol/server-filesystem', authType: 'none', transport: 'stdio', verified: false, writeTools: ['write_file'] },
  { id: 'fetch', name: 'Fetch', icon: '↗', description: 'Fetch public web content.', installCommand: 'npx -y @modelcontextprotocol/server-fetch', authType: 'none', transport: 'stdio', verified: false },
  { id: 'microsoft365', name: 'Microsoft 365', icon: 'M365', description: 'Outlook mail, calendar and OneDrive via Microsoft Graph. Off until Azure public client ID is set (Settings or PIT_M365_CLIENT_ID). Consent: Mail.Read, Mail.Send, Calendars.ReadWrite, Files.Read, offline_access, User.Read.', installCommand: 'Set PIT_M365_CLIENT_ID (and optional PIT_M365_TENANT) or enter the Azure public client ID in Settings', authType: 'oauth2.1-pkce', transport: 'http', verified: false, writeTools: ['outlook_draft', 'outlook_send', 'calendar_create'] },
]

export function validateConnectorCatalog(entries: unknown): entries is ConnectorCatalogEntry[] {
  return Array.isArray(entries) && entries.every((entry) => {
    if (!entry || typeof entry !== 'object') return false
    const value = entry as Record<string, unknown>
    return ['id', 'name', 'icon', 'description', 'installCommand', 'authType', 'transport', 'verified'].every((key) => typeof value[key] === (key === 'verified' ? 'boolean' : 'string')) &&
      ['none', 'oauth2.1-pkce', 'api-key'].includes(String(value.authType)) && ['stdio', 'http', 'sse'].includes(String(value.transport))
  })
}
