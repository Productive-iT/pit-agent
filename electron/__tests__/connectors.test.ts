import { describe, expect, it, vi } from 'vitest'
import { callConnectedConnectorTool, disconnectConnectorRecord } from '../handlers/connectors'

describe('connector disconnect safety', () => {
  it('wipes local Microsoft 365 tokens when revoke fails and leaves calls disconnected', async () => {
    let store: Record<string, string> = {
      microsoft365: JSON.stringify({ accessToken: 'access-secret', refreshToken: 'refresh-secret', revokeEndpoint: 'https://graph.invalid/revoke' }),
    }
    const revoke = vi.fn().mockRejectedValue(new Error('revoke unavailable'))
    const result = await disconnectConnectorRecord('microsoft365', {
      read: async () => ({ ...store }),
      write: async (next) => { store = { ...next } },
      revoke,
    })
    expect(result).toEqual({ success: true, connected: false })
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(store.microsoft365).toBeUndefined()
    await expect(callConnectedConnectorTool('microsoft365', 'outlook_search', { query: 'invoices' })).resolves.toBeUndefined()
  })
})
