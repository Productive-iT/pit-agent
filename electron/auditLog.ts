import fs from 'fs'
import path from 'path'

export const AUDIT_DIRECTORY = 'audit'
export const AUDIT_FILE = 'actions.jsonl'
export const MAX_AUDIT_ENTRIES = 2000
export const MAX_AUDIT_BYTES = 1_000_000

export type AuditEvent = {
  action: string
  outcome: 'requested' | 'allowed' | 'blocked' | 'finished'
  tool?: string
  risk?: string
  reasonCode?: string
  targetCount?: number
}

export type StoredAuditEvent = AuditEvent & { timestamp: string }

function auditPath(userDataDir: string): string {
  return path.join(userDataDir, AUDIT_DIRECTORY, AUDIT_FILE)
}

function safeText(value: unknown, max = 80): string | undefined {
  if (typeof value !== 'string') return undefined
  const redacted = value
    .replace(/((?:api[_-]?key|access[_-]?token|token|auth(?:orization)?|password|secret|private[_-]?key))\s*[:=]\s*[^\s,;]+/ig, '$1=[redacted]')
    .replace(/(?:postgres(?:ql)?:\/\/[^/:@]+):[^@/]*@/ig, '$1:[redacted]@')
    .replace(/[\r\n\t]/g, ' ')
  return redacted.slice(0, max)
}

function safeEvent(event: AuditEvent): AuditEvent {
  return {
    action: safeText(event.action, 60) || 'unknown',
    outcome: event.outcome,
    ...(safeText(event.tool, 60) ? { tool: safeText(event.tool, 60) } : {}),
    ...(safeText(event.risk, 30) ? { risk: safeText(event.risk, 30) } : {}),
    ...(safeText(event.reasonCode, 100) ? { reasonCode: safeText(event.reasonCode, 100) } : {}),
    ...(Number.isFinite(event.targetCount) ? { targetCount: Math.max(0, Math.min(1000, Math.floor(event.targetCount!))) } : {}),
  }
}

function boundedLines(content: string): string[] {
  const lines = content.split(/\r?\n/).filter(Boolean)
  return lines.slice(-MAX_AUDIT_ENTRIES)
}

/** Append bounded, metadata-only action evidence. Failures never block the user action. */
export function appendAuditEvent(userDataDir: string, event: AuditEvent): void {
  try {
    const file = auditPath(userDataDir)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const line = JSON.stringify({ ...safeEvent(event), timestamp: new Date().toISOString() })
    let lines: string[] = []
    try { lines = boundedLines(fs.readFileSync(file, 'utf8')) } catch { /* ignore */ }
    lines.push(line)
    let content = lines.slice(-MAX_AUDIT_ENTRIES).join('\n') + '\n'
    while (Buffer.byteLength(content, 'utf8') > MAX_AUDIT_BYTES && lines.length > 1) {
      lines.shift()
      content = lines.join('\n') + '\n'
    }
    const temporary = `${file}.tmp`
    fs.writeFileSync(temporary, content, 'utf8')
    fs.renameSync(temporary, file)
  } catch {
    // Auditing is best effort and must never turn a tool failure into a crash.
  }
}

export async function readAuditEvents(userDataDir: string): Promise<StoredAuditEvent[]> {
  try {
    const content = await fs.promises.readFile(auditPath(userDataDir), 'utf8')
    return boundedLines(content).flatMap((line) => {
      try { return [JSON.parse(line) as StoredAuditEvent] } catch { return [] }
    })
  } catch {
    return []
  }
}
