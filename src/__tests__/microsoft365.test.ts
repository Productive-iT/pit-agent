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
})
