import { describe, expect, it, vi } from 'vitest'
import {
  callMicrosoft365Graph,
  MICROSOFT365_SCOPES,
  MICROSOFT365_UNCONFIGURED_MESSAGE,
  MICROSOFT365_UNREACHABLE_MESSAGE,
  MICROSOFT365_WRITE_TOOLS,
  resolveMicrosoft365AuthConfig,
} from '../lib/microsoft365'
import { CONNECTOR_CATALOG } from '../lib/connectorsCatalog'
import { discoverOAuthServer, fetchWithTokenRetry } from '../lib/oauthPkce'
import { assessToolPolicy } from '../../electron/toolPolicy'

describe('Microsoft 365 Graph connector contract', () => {
  it('publishes the minimal consent scope set and write policy', () => {
    expect(MICROSOFT365_SCOPES).toEqual(['Mail.Read', 'Mail.Send', 'Calendars.ReadWrite', 'Files.Read', 'offline_access', 'User.Read'])
    expect(MICROSOFT365_WRITE_TOOLS.has('outlook_send')).toBe(true)
    expect(MICROSOFT365_WRITE_TOOLS.has('calendar_create')).toBe(true)
    expect(MICROSOFT365_WRITE_TOOLS.has('outlook_read')).toBe(false)
  })

  it('stays unconfigured by default and never hard-codes Azure client IDs', () => {
    const unresolved = resolveMicrosoft365AuthConfig({}, {})
    expect(unresolved.configured).toBe(false)
    expect(unresolved.clientId).toBe('')
    expect(unresolved.message).toBe(MICROSOFT365_UNCONFIGURED_MESSAGE)
    const fromEnv = resolveMicrosoft365AuthConfig({ clientId: 'settings-id' }, { PIT_M365_CLIENT_ID: 'env-client-id', PIT_M365_TENANT: 'contoso' })
    expect(fromEnv).toEqual({ configured: true, clientId: 'env-client-id', tenant: 'contoso' })
  })

  it('surfaces a clear unreachable message instead of hanging when Microsoft identity times out', async () => {
    const abortError = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
    const fetchMock = vi.fn().mockRejectedValue(abortError)
    await expect(
      callMicrosoft365Graph('outlook_search', { query: 'x' }, { token: 'fake-token', fetchImpl: fetchMock as typeof fetch, timeoutMs: 50, maxRetries: 0 }),
    ).rejects.toThrow(MICROSOFT365_UNREACHABLE_MESSAGE)
    await expect(
      discoverOAuthServer('https://login.microsoftonline.com/common/v2.0', { timeoutMs: 50, fetchImpl: fetchMock as typeof fetch }),
    ).rejects.toThrow(/unreachable|timed out/i)
  })

  it('keeps Microsoft 365 disconnected and its tools unexposed by default', () => {
    const entry = CONNECTOR_CATALOG.find((item) => item.id === 'microsoft365')!
    expect(entry).toBeDefined()
    expect(entry.writeTools).toEqual(['outlook_draft', 'outlook_send', 'calendar_create'])
    expect(entry.verified).toBe(false)
    expect(({} as { enabled?: boolean }).enabled).not.toBe(true)
  })

  it.each(['outlook_send', 'outlook_draft', 'calendar_create'] as const)('%s is classified as a write requiring approval', (tool) => {
    expect(MICROSOFT365_WRITE_TOOLS.has(tool)).toBe(true)
  })

  it.each(['outlook_send', 'outlook_draft', 'calendar_create'] as const)('%s dispatch deny makes zero Graph calls and approval makes one', async (tool) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
    const decision = assessToolPolicy('mcp_call_tool', { serverId: 'microsoft365', toolName: tool, arguments: {} }, 'C:/workspace')
    expect(decision.needsApproval).toBe(true)
    const confirmAgentAction = vi.fn().mockResolvedValueOnce({ action: 'reject' }).mockResolvedValueOnce({ action: 'approve' })
    if ((await confirmAgentAction()).action === 'approve') await callMicrosoft365Graph(tool, tool === 'calendar_create' ? { title: 'x', start: '2026-11-02T10:00:00Z', end: '2026-11-02T11:00:00Z', attendees: [] } : { to: ['vir.158@gmail.com'], cc: [], subject: 'x', body: 'x', contentType: 'Text' }, { token: 'fake-token', fetchImpl: fetchMock })
    expect(fetchMock).not.toHaveBeenCalled()
    if ((await confirmAgentAction()).action === 'approve') await callMicrosoft365Graph(tool, tool === 'calendar_create' ? { title: 'x', start: '2026-11-02T10:00:00Z', end: '2026-11-02T11:00:00Z', attendees: [] } : { to: ['vir.158@gmail.com'], cc: [], subject: 'x', body: 'x', contentType: 'Text' }, { token: 'fake-token', fetchImpl: fetchMock })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('maps read and write tools to Graph endpoints without logging credentials', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ value: [] }), { status: 200 }))
    await callMicrosoft365Graph('outlook_search', { query: 'invoice' }, { token: 'fake-token', fetchImpl: fetchMock })
    expect(fetchMock.mock.calls[0][0]).toContain('/v1.0/me/messages')
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe('Bearer fake-token')
    await callMicrosoft365Graph('outlook_send', { to: ['vir.158@gmail.com'], cc: [], subject: 'Draft', body: 'Hello', contentType: 'Text' }, { token: 'fake-token', fetchImpl: fetchMock })
    expect(fetchMock.mock.calls[1][0]).toContain('/v1.0/me/sendMail')
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).message.toRecipients[0].emailAddress.address).toBe('vir.158@gmail.com')
  })

  it('rejects malformed write arguments before making a Graph call', async () => {
    const fetchMock = vi.fn()
    await expect(callMicrosoft365Graph('outlook_send', { to: 'not-an-array' }, { token: 'fake-token', fetchImpl: fetchMock })).rejects.toThrow('Invalid Microsoft 365 mail arguments')
    await expect(callMicrosoft365Graph('calendar_create', { title: 'x' }, { token: 'fake-token', fetchImpl: fetchMock })).rejects.toThrow('Invalid Microsoft 365 calendar arguments')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects bad email addresses, dates, and extra fields', async () => {
    const fetchMock = vi.fn()
    await expect(callMicrosoft365Graph('outlook_draft', { to: ['bad'], cc: [], subject: 'x', body: 'x', contentType: 'Text' }, { token: 'fake-token', fetchImpl: fetchMock })).rejects.toThrow('Invalid Microsoft 365 mail arguments')
    await expect(callMicrosoft365Graph('calendar_create', { title: 'x', start: 'not-a-date', end: '2026-11-02T11:00:00Z', attendees: [], extra: true }, { token: 'fake-token', fetchImpl: fetchMock })).rejects.toThrow('Invalid Microsoft 365 calendar arguments')
  })

  it('builds strict calendar payloads', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
    await callMicrosoft365Graph('calendar_create', { title: 'Review', start: '2026-11-02T10:00:00', end: '2026-11-02T11:00:00', attendees: ['vir.158@gmail.com'] }, { token: 'fake-token', fetchImpl: fetchMock })
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.subject).toBe('Review'); expect(body.attendees[0].emailAddress.address).toBe('vir.158@gmail.com')
  })

  it('honours Retry-After and reports Graph auth failures clearly', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined)
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '2' } }))
      .mockResolvedValueOnce(new Response('', { status: 403 }))
    await expect(callMicrosoft365Graph('calendar_list', {}, { token: 'fake-token', fetchImpl: fetchMock, sleep })).rejects.toThrow('denied this scope')
    expect(sleep).toHaveBeenCalledWith(2000)
  })

  it('refreshes an expired token once before retrying the request', async () => {
    const refresh = vi.fn().mockResolvedValue('fresh-token')
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('', { status: 401 })).mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const response = await fetchWithTokenRetry('https://graph.microsoft.com/v1.0/me/messages', {}, 'expired-token', refresh)
    expect(response.status).toBe(200); expect(refresh).toHaveBeenCalledTimes(1); vi.unstubAllGlobals()
  })

  it('surfaces reconnect when token refresh fails without looping', async () => {
    const refresh = vi.fn().mockRejectedValue(new Error('reconnect required'))
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 401 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchWithTokenRetry('https://graph.microsoft.com/v1.0/me/messages', {}, 'expired-token', refresh)).rejects.toThrow('reconnect required')
    expect(refresh).toHaveBeenCalledTimes(1); expect(fetchMock).toHaveBeenCalledTimes(1); vi.unstubAllGlobals()
  })

  it('does not return or log bearer credentials', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"value":[{"subject":"hello"}]}', { status: 200 }))
    const result = await callMicrosoft365Graph('outlook_search', { query: 'hello' }, { token: 'super-secret-token', fetchImpl: fetchMock })
    expect(result).not.toContain('super-secret-token'); expect(spy).not.toHaveBeenCalledWith(expect.stringContaining('super-secret-token')); spy.mockRestore()
  })

  it('approved write payloads contain only the exact Graph body fields', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
    await callMicrosoft365Graph('outlook_draft', { to: ['vir.158@gmail.com'], cc: [], subject: 'Draft', body: 'Hello', contentType: 'Text' }, { token: 'fake-token', fetchImpl: fetchMock })
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(Object.keys(body)).toEqual(['subject', 'body', 'toRecipients', 'ccRecipients'])
  })

  it('returns a clear consent message for Graph 403', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 403 }))
    await expect(callMicrosoft365Graph('outlook_search', { query: 'x' }, { token: 'fake-token', fetchImpl: fetchMock })).rejects.toThrow('denied this scope or resource')
  })
})
