/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Side-by-side model compare dialog (#91).
 * Pick 2-3 configured models, confirm once when any model is remote (with
 * estimated cost or "unknown"), watch parallel streams, then pick a winner.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ComparedReply, Settings } from '../types'
import {
  COMPARE_ASSUMED_OUTPUT_TOKENS, MAX_COMPARE_MODELS, MIN_COMPARE_MODELS,
  compareModelKey, compareModelLabel, compareReplyCost, estimateCompareCost, estimateCompareTokens, formatCompareCost,
  listCompareCandidates, remoteCompareModels, sanitizeCompareRequest,
  type CompareModelCandidate, type CompareModelRef, type CompareStreamEvent,
} from '../lib/modelCompare'

export type CompareWinner = {
  providerId: string
  model: string
  content: string
  compared: ComparedReply[]
}

type ModelCompareProps = {
  prompt: string
  context: string
  history: Array<{ role: 'user' | 'assistant'; content: string }>
  conversationId?: string
  settings: Settings
  onClose: () => void
  onUseWinner: (winner: CompareWinner) => void | Promise<void>
}

type PaneStatus = 'queued' | 'streaming' | 'done' | 'error' | 'cancelled'

type Pane = {
  streamIndex: number
  providerId: string
  providerName: string
  model: string
  local: boolean
  text: string
  status: PaneStatus
  error?: string
  firstTokenMs?: number | null
  totalMs?: number
  inputTokens?: number
  outputTokens?: number
  cost?: number | null
}

type Phase = 'pick' | 'confirm' | 'running' | 'done'

const TERMINAL: PaneStatus[] = ['done', 'error', 'cancelled']

function statusLabel(status: PaneStatus): string {
  if (status === 'queued') return 'Waiting'
  if (status === 'streaming') return 'Streaming…'
  if (status === 'done') return 'Done'
  if (status === 'cancelled') return 'Stopped'
  return 'Failed'
}

function formatMs(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)} ms` : '—'
}

export default function ModelCompare({ prompt, context, history, conversationId, settings, onClose, onUseWinner }: ModelCompareProps) {
  const [phase, setPhase] = useState<Phase>('pick')
  const [selected, setSelected] = useState<string[]>([])
  const [panes, setPanes] = useState<Pane[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const compareIdRef = useRef<string | null>(null)
  const bufferRef = useRef<CompareStreamEvent[]>([])
  const settingsRef = useRef(settings)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    settingsRef.current = settings
    onCloseRef.current = onClose
  })

  const candidates = useMemo<CompareModelCandidate[]>(() => listCompareCandidates(settings), [settings])
  const providers = useMemo(() => settings.providers || [], [settings.providers])
  const inputTokensEstimate = estimateCompareTokens(prompt + (context ? `\n\n${context}` : ''))

  const selectedRefs = useMemo<CompareModelRef[]>(() => {
    const byKey = new Map(candidates.map((candidate) => [compareModelKey(candidate), candidate]))
    return selected.map((key) => {
      const [providerId, model] = key.split('::')
      return byKey.has(key) ? { providerId: byKey.get(key)!.providerId, model: byKey.get(key)!.model } : { providerId: providerId || '', model: model || '' }
    })
  }, [candidates, selected])

  const remoteSelected = useMemo(() => remoteCompareModels(selectedRefs, providers), [selectedRefs, providers])

  const applyEvent = useCallback((event: CompareStreamEvent) => {
    setPanes((current) => current.map((pane) => {
      if (pane.streamIndex !== event.streamIndex) return pane
      if (event.type === 'chunk') {
        return { ...pane, text: pane.text + event.text, status: 'streaming' as PaneStatus }
      }
      if (event.type === 'done') {
        return {
          ...pane,
          text: event.text || pane.text,
          status: 'done' as PaneStatus,
          firstTokenMs: event.firstTokenMs,
          totalMs: event.totalMs,
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          cost: compareReplyCost(settingsRef.current.pricingTable, {
            providerId: pane.providerId, model: pane.model, inputTokens: event.inputTokens, outputTokens: event.outputTokens,
          }),
        }
      }
      if (event.type === 'error') {
        return { ...pane, status: 'error' as PaneStatus, error: event.error, totalMs: event.totalMs }
      }
      return { ...pane, status: 'cancelled' as PaneStatus, text: event.text || pane.text, totalMs: event.totalMs }
    }))
  }, [])

  useEffect(() => {
    const unsubscribe = window.api.onCompareStream?.((event) => {
      const known = compareIdRef.current
      if (!event || typeof event.compareId !== 'string') return
      if (!known) {
        bufferRef.current.push(event)
        if (bufferRef.current.length > 200) bufferRef.current.shift()
        return
      }
      if (event.compareId !== known) return
      applyEvent(event)
    })
    return () => { unsubscribe?.() }
  }, [applyEvent])

  const allPanesTerminal = panes.length > 0 && panes.every((pane) => TERMINAL.includes(pane.status))
  const displayPhase: Phase = phase === 'running' && allPanesTerminal ? 'done' : phase

  const flushBuffered = useCallback((compareId: string) => {
    const matching = bufferRef.current.filter((event) => event.compareId === compareId)
    bufferRef.current = []
    for (const event of matching) applyEvent(event)
  }, [applyEvent])

  const toggle = (key: string) => {
    setSelected((current) => {
      if (current.includes(key)) return current.filter((item) => item !== key)
      if (current.length >= MAX_COMPARE_MODELS) return current
      return [...current, key]
    })
  }

  const runCompare = useCallback(async (confirmedRemote: boolean) => {
    const sanitized = sanitizeCompareRequest({
      prompt, models: selectedRefs, conversationId, context, history, confirmedRemote,
    })
    if (!sanitized.ok) {
      setError(sanitized.error)
      setPhase('pick')
      return
    }
    setError('')
    setBusy(true)
    compareIdRef.current = null
    bufferRef.current = []
    const initialPanes: Pane[] = sanitized.request.models.map((ref, index) => ({
      streamIndex: index,
      providerId: ref.providerId,
      providerName: providers.find((provider) => provider.id === ref.providerId)?.name || ref.providerId,
      model: ref.model,
      local: !remoteCompareModels([ref], providers).length,
      text: '',
      status: 'queued',
    }))
    setPanes(initialPanes)
    setPhase('running')
    try {
      const result = await window.api.aiCompareStart({
        prompt: sanitized.request.prompt,
        models: sanitized.request.models,
        conversationId: sanitized.request.conversationId,
        context: sanitized.request.context,
        history: sanitized.request.history,
        confirmedRemote,
      })
      if ('error' in result) {
        setPanes([])
        if (result.code === 'REMOTE_CONFIRM_REQUIRED') {
          setPhase('confirm')
        } else {
          setError(result.error)
          setPhase('pick')
        }
        return
      }
      compareIdRef.current = result.compareId
      flushBuffered(result.compareId)
    } catch (err: any) {
      setPanes([])
      setError(String(err?.message || err || 'Could not start compare.'))
      setPhase('pick')
    } finally {
      setBusy(false)
    }
  }, [prompt, selectedRefs, conversationId, context, history, providers, flushBuffered])

  const stopAll = useCallback(async () => {
    const id = compareIdRef.current
    if (!id) return
    await Promise.resolve(window.api.aiCompareCancel(id)).catch(() => {})
  }, [])

  const stopPane = useCallback(async (streamIndex: number) => {
    const id = compareIdRef.current
    if (!id) return
    await Promise.resolve(window.api.aiCompareCancel(id, streamIndex)).catch(() => {})
  }, [])

  const close = useCallback(() => {
    if (displayPhase === 'running') void stopAll()
    onCloseRef.current()
  }, [displayPhase, stopAll])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [close])

  const chooseWinner = useCallback(async (pane: Pane) => {
    if ((pane.status !== 'done' && pane.status !== 'cancelled') || !pane.text.trim()) return
    const compared: ComparedReply[] = panes.map((item) => ({
      providerId: item.providerId,
      model: item.model,
      content: item.text,
      status: item.status === 'queued' || item.status === 'streaming' ? 'cancelled' : item.status,
      ...(item.error ? { error: item.error } : {}),
      ...(item.firstTokenMs !== undefined ? { firstTokenMs: item.firstTokenMs } : {}),
      ...(item.totalMs !== undefined ? { totalMs: item.totalMs } : {}),
      ...(item.inputTokens !== undefined ? { inputTokens: item.inputTokens } : {}),
      ...(item.outputTokens !== undefined ? { outputTokens: item.outputTokens } : {}),
      ...(item.cost !== undefined ? { cost: item.cost } : {}),
      winner: item.streamIndex === pane.streamIndex,
    }))
    await onUseWinner({ providerId: pane.providerId, model: pane.model, content: pane.text, compared })
  }, [panes, onUseWinner])

  if (displayPhase === 'pick') {
    const remoteKeys = new Set(remoteSelected.map((ref) => compareModelKey(ref)))
    return (
      <div className="vd-dialog-backdrop" onClick={close}>
        <div className="vd-compare-dialog" role="dialog" aria-label="Compare models" data-testid="compare-picker" onClick={(event) => event.stopPropagation()}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong>Compare models</strong>
            <button className="btn btn-sm" onClick={close}>Close</button>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Pick {MIN_COMPARE_MODELS} or {MAX_COMPARE_MODELS} models. Each gets the same prompt and attached context.</div>
          {error && <div role="alert" data-testid="compare-error" style={{ fontSize: 12, color: 'var(--error)' }}>{error}</div>}
          {candidates.length < MIN_COMPARE_MODELS
            ? <div data-testid="compare-no-candidates" style={{ fontSize: 12, color: 'var(--text-muted)' }}>Configure at least 2 providers (or 2 models on one provider) before comparing.</div>
            : (
              <div className="vd-compare-list" role="group" aria-label="Compare model candidates">
                {candidates.map((candidate) => {
                  const key = compareModelKey(candidate)
                  const checked = selected.includes(key)
                  const disabled = !checked && selected.length >= MAX_COMPARE_MODELS
                  return (
                    <label key={key} className="vd-compare-candidate">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        aria-label={`Compare with ${candidate.label}`}
                        onChange={() => toggle(key)}
                      />
                      <span style={{ flex: 1, fontSize: 12 }}>{candidate.label}</span>
                      <span className="badge" style={{ fontSize: 10 }}>{remoteKeys.has(key) || !candidate.local ? 'remote' : 'local'}</span>
                    </label>
                  )
                })}
              </div>
            )}
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{selected.length} of {MAX_COMPARE_MODELS} selected · {selected.length >= MIN_COMPARE_MODELS ? 'Ready' : `Pick ${MIN_COMPARE_MODELS - selected.length} more`}</div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn btn-sm" onClick={close}>Cancel</button>
            <button
              className="btn btn-sm btn-primary"
              data-testid="compare-start"
              disabled={busy || selected.length < MIN_COMPARE_MODELS || selected.length > MAX_COMPARE_MODELS}
              onClick={() => { if (remoteSelected.length > 0) setPhase('confirm'); else void runCompare(false) }}
            >Compare</button>
          </div>
        </div>
      </div>
    )
  }

  if (displayPhase === 'confirm') {
    return (
      <div className="vd-dialog-backdrop" onClick={() => setPhase('pick')}>
        <div className="vd-compare-dialog" role="dialog" aria-label="Confirm remote models" data-testid="compare-confirm" onClick={(event) => event.stopPropagation()}>
          <strong>Confirm remote models</strong>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            These models send your prompt to a remote provider. Estimated cost for this prompt:
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, display: 'grid', gap: 4 }}>
            {remoteSelected.map((ref) => {
              const cost = estimateCompareCost(settings.pricingTable, ref.providerId, ref.model, inputTokensEstimate, COMPARE_ASSUMED_OUTPUT_TOKENS)
              return (
                <li key={compareModelKey(ref)}>
                  {compareModelLabel(settings, ref.providerId, ref.model)} — {formatCompareCost(cost)}
                </li>
              )
            })}
          </ul>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>No request is sent to a remote model until you confirm.</div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn btn-sm" data-testid="compare-confirm-cancel" onClick={() => setPhase('pick')}>Cancel</button>
            <button className="btn btn-sm btn-primary" data-testid="compare-confirm-send" onClick={() => void runCompare(true)}>Send to remote models</button>
          </div>
        </div>
      </div>
    )
  }

  const running = displayPhase === 'running'
  return (
    <div className="vd-dialog-backdrop">
      <div className="vd-compare-dialog" role="dialog" aria-label="Model compare results" data-testid="compare-panes" onClick={(event) => event.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <strong>Model compare</strong>
          <div style={{ display: 'flex', gap: 8 }}>
            {running && <button className="btn btn-sm btn-error" data-testid="compare-stop-all" onClick={() => void stopAll()}>Stop all</button>}
            <button className="btn btn-sm" onClick={close}>Close</button>
          </div>
        </div>
        {error && <div role="alert" style={{ fontSize: 12, color: 'var(--error)' }}>{error}</div>}
        <div className="vd-compare-panes">
          {panes.map((pane) => {
            const done = pane.status === 'done'
            const selectable = (done || pane.status === 'cancelled') && pane.text.trim().length > 0
            return (
              <div
                key={pane.streamIndex}
                className="vd-compare-pane"
                data-testid={`compare-pane-${pane.streamIndex}`}
                data-status={pane.status}
                data-model={pane.model}
                data-provider={pane.providerId}
              >
                <div className="vd-compare-pane-head">
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{pane.providerName} · {pane.model}</span>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{pane.local ? 'local' : 'remote'} · {statusLabel(pane.status)}</span>
                    {pane.status === 'streaming' && (
                      <button
                        className="btn btn-sm btn-error"
                        data-testid={`compare-stop-${pane.streamIndex}`}
                        aria-label={`Stop ${pane.model}`}
                        onClick={() => void stopPane(pane.streamIndex)}
                      >Stop</button>
                    )}
                  </div>
                </div>
                <div className="vd-compare-pane-body" aria-live="polite" style={pane.status === 'error' ? { color: 'var(--error)' } : undefined}>
                  {pane.status === 'error' ? (pane.error || 'Request failed.') : (pane.text || (pane.status === 'queued' ? 'Waiting…' : pane.status === 'streaming' ? '…' : pane.status === 'cancelled' ? 'Stopped.' : ''))}
                </div>
                {(pane.status === 'done' || pane.status === 'error' || pane.status === 'cancelled') && (
                  <div className="vd-compare-pane-meta">
                    <span>First token: {formatMs(pane.firstTokenMs)} · Total: {formatMs(pane.totalMs)}</span>
                    {pane.status === 'done' && (
                      <span>Tokens: {pane.inputTokens ?? 0} in / {pane.outputTokens ?? 0} out · Cost: {formatCompareCost(pane.cost ?? null)}</span>
                    )}
                    {selectable && (
                      <button
                        className="btn btn-sm btn-primary"
                        data-testid={`compare-use-${pane.streamIndex}`}
                        title={`Use this reply from ${pane.providerName} · ${pane.model}`}
                        onClick={() => void chooseWinner(pane)}
                      >Use this</button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
