// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  beginTrustPrompt,
  isStaleAfterTrustPrompt,
  needsWorkspaceTrustPrompt,
  onPublishDuringTrustPrompt,
  settleTrustPrompt,
  shouldReplayQueuedPublish,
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

  it('gives one prompt for two concurrent untrusted publishes to the same path', () => {
    let prompts = 0
    const gate = beginTrustPrompt('C:/untrusted-a')
    prompts += 1
    const duplicate = onPublishDuringTrustPrompt(gate, 'C:/untrusted-a')
    expect(duplicate.disposition).toBe('drop')
    expect(prompts).toBe(1)
  })

  it('queues only the latest other path while a prompt is pending', () => {
    let gate = beginTrustPrompt('C:/untrusted-a')
    const firstOther = onPublishDuringTrustPrompt(gate, 'C:/untrusted-b')
    expect(firstOther.disposition).toBe('queue')
    if (firstOther.disposition !== 'queue') throw new Error('expected queue')
    gate = firstOther.gate
    const secondOther = onPublishDuringTrustPrompt(gate, 'C:/untrusted-c')
    expect(secondOther.disposition).toBe('queue')
    if (secondOther.disposition !== 'queue') throw new Error('expected queue')
    expect(secondOther.gate.queuedPath).toBe('C:/untrusted-c')
    const settled = settleTrustPrompt(secondOther.gate)
    expect(settled.nextPath).toBe('C:/untrusted-c')
    expect(settled.gate.pendingPath).toBeNull()
  })

  it('ignores a stale publish after the trust prompt resolves', () => {
    expect(isStaleAfterTrustPrompt('C:/was', 'C:/was')).toBe(false)
    expect(isStaleAfterTrustPrompt('C:/was', 'C:/changed')).toBe(true)
    expect(isStaleAfterTrustPrompt('', 'C:/now')).toBe(true)
  })

  it('replays a queued publish when the workspace did not change', () => {
    expect(shouldReplayQueuedPublish('C:/a', 'C:/a', 'C:/a')).toBe(true)
    expect(shouldReplayQueuedPublish('C:/a', 'C:/a', 'C:/b')).toBe(true)
  })

  it('drops a pre-switch snapshot after the workspace changed', () => {
    expect(shouldReplayQueuedPublish('C:/old', 'C:/new', 'C:/old')).toBe(false)
  })

  it('replays a genuinely new queued path after the workspace changed', () => {
    expect(shouldReplayQueuedPublish('C:/old', 'C:/new', 'C:/other')).toBe(true)
  })
})
