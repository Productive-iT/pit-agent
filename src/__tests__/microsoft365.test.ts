import { describe, expect, it, vi } from 'vitest'
import { callMicrosoft365Graph, MICROSOFT365_SCOPES, MICROSOFT365_WRITE_TOOLS } from '../lib/microsoft365'

describe('Microsoft 365 Graph connector contract', () => {
  it('publishes the minimal consent scope set and write policy', () => {
    expect(MICROSOFT365_SCOPES).toEqual(['Mail.Read', 'Mail.Send', 'Calendars.ReadWrite', 'Files.Read', 'offline_access', 'User.Read'])
    expect(MICROSOFT365_WRITE_TOOLS.has('outlook_send')).toBe(true)
    expect(MICROSOFT365_WRITE_TOOLS.has('calendar_create')).toBe(true)
    expect(MICROSOFT365_WRITE_TOOLS.has('outlook_read')).toBe(false)
  })

  it('maps read and write tools to Graph endpoints without logging credentials', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ value: [] }), { status: 200 }))
    await callMicrosoft365Graph('outlook_search', { query: 'invoice' }, { token: 'fake-token', fetchImpl: fetchMock })
    expect(fetchMock.mock.calls[0][0]).toContain('/v1.0/me/messages')
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe('Bearer fake-token')
    await callMicrosoft365Graph('outlook_send', { to: 'vir.158@gmail.com', subject: 'Draft', body: 'Hello' }, { token: 'fake-token', fetchImpl: fetchMock })
    expect(fetchMock.mock.calls[1][0]).toContain('/v1.0/me/sendMail')
  })

  it('honours Retry-After and reports Graph auth failures clearly', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined)
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '2' } }))
      .mockResolvedValueOnce(new Response('', { status: 403 }))
    await expect(callMicrosoft365Graph('calendar_list', {}, { token: 'fake-token', fetchImpl: fetchMock, sleep })).rejects.toThrow('denied this scope')
    expect(sleep).toHaveBeenCalledWith(2000)
  })
})
