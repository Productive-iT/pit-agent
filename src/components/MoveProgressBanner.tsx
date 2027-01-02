import { useEffect, useState } from 'react'
import type { MoveProgress } from '../lib/moveProgress'

function moveName(target: string): string {
  return target.split(/[\\/]/).filter(Boolean).pop() || target
}

function moveDetail(move: MoveProgress): string {
  if (move.phase === 'scanning') return move.filesCopied > 0 ? `Preparing move (${move.filesCopied} files found)` : 'Preparing move'
  if (move.phase === 'finalizing') return 'Finalizing move'
  if (move.phase === 'deleting-source') return 'Removing source'
  if (move.totalBytes > 0) {
    const percent = Math.min(100, Math.round((move.bytesCopied / move.totalBytes) * 100))
    return `${percent}% (${move.filesCopied}/${move.totalFiles} files)`
  }
  if (move.totalFiles > 0) return `${move.filesCopied}/${move.totalFiles} files`
  return 'Copying'
}

export default function MoveProgressBanner() {
  const [moves, setMoves] = useState<Record<string, MoveProgress>>({})

  useEffect(() => {
    const unsubscribe = window.api.onRenameProgress?.((progress) => {
      if (!progress || typeof progress.operationId !== 'string') return
      const finished = progress.phase === 'done' || progress.phase === 'cancelled' || progress.phase === 'error'
      setMoves((prev) => {
        if (finished) {
          if (!(progress.operationId in prev)) return prev
          const next = { ...prev }
          delete next[progress.operationId]
          return next
        }
        return { ...prev, [progress.operationId]: progress }
      })
    })
    return () => { if (typeof unsubscribe === 'function') unsubscribe() }
  }, [])

  const active = Object.values(moves)
  if (!active.length) return null

  return (
    <div className="vd-move-progress" role="status">
      {active.map((move) => (
        <div key={move.operationId} className="vd-move-progress-row">
          <div className="vd-move-progress-label">Moving {moveName(move.to)}: {moveDetail(move)}</div>
          <div className="vd-move-progress-bar">
            <progress value={move.bytesCopied} max={Math.max(1, move.totalBytes)} aria-label={`Move progress for ${moveName(move.to)}`} />
            {(move.phase === 'scanning' || move.phase === 'copying') && (
              <button type="button" onClick={() => { void window.api.cancelRename?.(move.operationId) }}>Cancel</button>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
