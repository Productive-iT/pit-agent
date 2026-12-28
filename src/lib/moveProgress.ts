export type MoveProgressPhase =
  | 'scanning'
  | 'copying'
  | 'finalizing'
  | 'deleting-source'
  | 'done'
  | 'cancelled'
  | 'error'

export type MoveProgress = {
  operationId: string
  from: string
  to: string
  phase: MoveProgressPhase
  bytesCopied: number
  totalBytes: number
  filesCopied: number
  totalFiles: number
  currentPath?: string
  error?: string
}

let moveCounter = 0

export function createMoveOperationId(): string {
  moveCounter += 1
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2)
  return `move-${Date.now()}-${moveCounter}-${random}`
}
