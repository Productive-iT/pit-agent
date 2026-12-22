/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/** Pure helpers for workspace trust prompts and settings save refusals. */

export const UNTRUSTED_WORKSPACE_SAVE_ERROR =
  'Open that folder with Open folder before saving it as the workspace.'

export const WORKSPACE_TRUST_CANCEL_MESSAGE =
  'Workspace change cancelled. Open the folder with Open folder to trust it.'

export function sameWorkspace(a: string, b: string): boolean {
  if (!a || !b) return !a && !b
  return a.replace(/[\\/]+$/, '').toLocaleLowerCase() === b.replace(/[\\/]+$/, '').toLocaleLowerCase()
}

/** Non-empty settings.workspacePath must already be trusted by the main-process registry. */
export function untrustedSettingsWorkspaceError(
  workspacePath: unknown,
  isTrusted: (workspace: string) => boolean,
): string | null {
  if (typeof workspacePath !== 'string' || !workspacePath.trim()) return null
  return isTrusted(workspacePath) ? null : UNTRUSTED_WORKSPACE_SAVE_ERROR
}

/** True when a shared-state workspace switch needs an Open folder confirmation. */
export function needsWorkspaceTrustPrompt(
  currentWorkspace: string,
  nextWorkspace: string,
  isTrusted: (workspace: string) => boolean,
): boolean {
  if (typeof nextWorkspace !== 'string' || !nextWorkspace.trim()) return false
  if (sameWorkspace(currentWorkspace, nextWorkspace)) return false
  return !isTrusted(nextWorkspace)
}

/** In-flight trust-prompt gate: one prompt at a time, latest other path queued. */
export type TrustPromptGate = {
  pendingPath: string | null
  queuedPath: string | null
}

export type TrustPromptArrival =
  | { disposition: 'proceed' }
  | { disposition: 'drop' }
  | { disposition: 'queue'; gate: TrustPromptGate }

/** Decide what to do with an incoming publish while a trust prompt may be open. */
export function onPublishDuringTrustPrompt(
  gate: TrustPromptGate,
  incomingPath: string,
): TrustPromptArrival {
  if (!gate.pendingPath) return { disposition: 'proceed' }
  if (sameWorkspace(gate.pendingPath, incomingPath)) return { disposition: 'drop' }
  return {
    disposition: 'queue',
    gate: { pendingPath: gate.pendingPath, queuedPath: incomingPath },
  }
}

export function beginTrustPrompt(path: string): TrustPromptGate {
  return { pendingPath: path, queuedPath: null }
}

/** Clear the in-flight prompt and return any queued path to run next. */
export function settleTrustPrompt(gate: TrustPromptGate): { gate: TrustPromptGate; nextPath: string | null } {
  return {
    gate: { pendingPath: null, queuedPath: null },
    nextPath: gate.queuedPath,
  }
}

/** After the dialog closes, ignore the apply if another workspace won the race. */
export function isStaleAfterTrustPrompt(workspaceAtStart: string, workspaceNow: string): boolean {
  return !sameWorkspace(workspaceAtStart, workspaceNow)
}

/** Minimal shape of a renderer sender that can be checked before sending. */
export type PublishSenderLike = {
  isDestroyed?: () => boolean
  send?: (...args: any[]) => void
}

/** True when a sender is missing or its webContents reports it is destroyed. */
export function isSenderDestroyed(sender: PublishSenderLike | null | undefined): boolean {
  if (!sender) return true
  if (typeof sender.isDestroyed !== 'function') return false
  try {
    return sender.isDestroyed() === true
  } catch {
    return true
  }
}

/** Send to a renderer only when its webContents is still alive; never throws. */
export function sendToSender(sender: PublishSenderLike | null | undefined, channel: string, payload: unknown): boolean {
  if (isSenderDestroyed(sender)) return false
  if (typeof sender?.send !== 'function') return false
  try {
    sender.send(channel, payload)
    return true
  } catch {
    return false
  }
}

/**
 * Whether a queued shared-state publish should run after a trust prompt settles.
 * Drops pre-switch snapshots that still point at the workspace from when they were queued.
 */
export function shouldReplayQueuedPublish(
  workspaceAtQueue: string,
  workspaceNow: string,
  queuedPath: string,
): boolean {
  if (!sameWorkspace(workspaceAtQueue, workspaceNow) && sameWorkspace(queuedPath, workspaceAtQueue)) {
    return false
  }
  return true
}
