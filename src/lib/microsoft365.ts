export const MICROSOFT365_SCOPES = ['Mail.Read', 'Mail.Send', 'Calendars.ReadWrite', 'Files.Read', 'offline_access', 'User.Read'] as const

export type Microsoft365Tool = 'outlook_search' | 'outlook_read' | 'outlook_draft' | 'outlook_send' | 'calendar_list' | 'calendar_create' | 'onedrive_search' | 'onedrive_read'
export const MICROSOFT365_WRITE_TOOLS = new Set<Microsoft365Tool>(['outlook_draft', 'outlook_send', 'calendar_create'])

export interface GraphRequestOptions {
  token: string
  baseUrl?: string
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  maxRetries?: number
}

function graphPath(tool: Microsoft365Tool, args: Record<string, unknown>): { method: string; path: string; body?: unknown } {
  const id = encodeURIComponent(String(args.id || ''))
  const query = encodeURIComponent(String(args.query || args.search || ''))
  switch (tool) {
    case 'outlook_search': return { method: 'GET', path: `/v1.0/me/messages?$search=${query}` }
    case 'outlook_read': return { method: 'GET', path: `/v1.0/me/messages/${id}` }
    case 'outlook_draft': return { method: 'POST', path: '/v1.0/me/messages', body: { message: args.message || args } }
    case 'outlook_send': return { method: 'POST', path: '/v1.0/me/sendMail', body: { message: args.message || args, saveToSentItems: true } }
    case 'calendar_list': return { method: 'GET', path: '/v1.0/me/calendarView' }
    case 'calendar_create': return { method: 'POST', path: '/v1.0/me/events', body: args.event || args }
    case 'onedrive_search': return { method: 'GET', path: `/v1.0/me/drive/root/search(q='${query.replace(/'/g, "''")}')` }
    case 'onedrive_read': return { method: 'GET', path: `/v1.0/me/drive/items/${id}` }
  }
}

export async function callMicrosoft365Graph(tool: Microsoft365Tool, args: Record<string, unknown>, options: GraphRequestOptions): Promise<string> {
  const fetchImpl = options.fetchImpl || fetch
  const sleep = options.sleep || ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
  const maxRetries = options.maxRetries ?? 2
  const request = graphPath(tool, args)
  const baseUrl = options.baseUrl || 'https://graph.microsoft.com'
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const response = await fetchImpl(`${baseUrl}${request.path}`, {
      method: request.method,
      headers: { authorization: `Bearer ${options.token}`, accept: 'application/json', 'content-type': 'application/json' },
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
    })
    if (response.status === 429 && attempt < maxRetries) {
      const retryAfter = Number(response.headers.get('retry-after') || '1')
      await sleep(Math.min(Math.max(retryAfter * 1000, 0), 30_000))
      continue
    }
    if (response.status === 401) throw new Error('Microsoft Graph authentication expired.')
    if (response.status === 403) throw new Error('Microsoft Graph denied this scope or resource.')
    if (!response.ok) throw new Error(`Microsoft Graph returned ${response.status}.`)
    const text = await response.text()
    return text || '{}'
  }
  throw new Error('Microsoft Graph request failed after retries.')
}
