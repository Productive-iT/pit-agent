// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  needsWorkspaceTrustPrompt,
  UNTRUSTED_WORKSPACE_SAVE_ERROR,
  untrustedSettingsWorkspaceError,
  WORKSPACE_TRUST_CANCEL_MESSAGE,
} from '../lib/workspaceTrust'

describe('workspaceTrust', () => {
  it('refuses saving an untrusted settings.workspacePath', () => {
    const trust = (workspace: string) => workspace === 'C:/trusted'
    expect(untrustedSettingsWorkspaceError('', trust)).toBeNull()
    expect(untrustedSettingsWorkspaceError('C:/trusted', trust)).toBeNull()
    expect(untrustedSettingsWorkspaceError('C:/evil', trust)).toBe(UNTRUSTED_WORKSPACE_SAVE_ERROR)
  })

  it('flags untrusted shared-state workspace switches for a confirm prompt', () => {
    const trust = (workspace: string) => workspace === 'C:/trusted'
    expect(needsWorkspaceTrustPrompt('', 'C:/trusted', trust)).toBe(false)
    expect(needsWorkspaceTrustPrompt('C:/trusted', 'C:/trusted', trust)).toBe(false)
    expect(needsWorkspaceTrustPrompt('C:/trusted', 'C:/other', trust)).toBe(true)
    expect(needsWorkspaceTrustPrompt('', 'C:/evil', trust)).toBe(true)
    expect(WORKSPACE_TRUST_CANCEL_MESSAGE).toContain('cancelled')
  })
})
