// @vitest-environment node
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { appendAuditEvent, AUDIT_DIRECTORY, AUDIT_FILE, MAX_AUDIT_ENTRIES, readAuditEvents } from '../auditLog'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('action audit log', () => {
  it('persists bounded metadata without command text, paths, or secrets', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-audit-'))
    roots.push(root)
    appendAuditEvent(root, {
      action: 'tool.execute', outcome: 'requested', tool: 'run_command',
      reasonCode: 'token=do-not-store', targetCount: 2,
    })
    const file = path.join(root, AUDIT_DIRECTORY, AUDIT_FILE)
    expect(fs.existsSync(file)).toBe(true)
    const raw = fs.readFileSync(file, 'utf8')
    expect(raw).toContain('tool.execute')
    expect(raw).toContain('[redacted]')
    expect(raw).not.toContain('do-not-store')
    expect(raw).not.toContain('C:\\private')
    expect(await readAuditEvents(root)).toHaveLength(1)
  })

  it('keeps only the bounded recent entries and survives malformed lines', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-audit-cap-'))
    roots.push(root)
    const file = path.join(root, AUDIT_DIRECTORY, AUDIT_FILE)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Array.from({ length: MAX_AUDIT_ENTRIES + 24 }, (_, index) => JSON.stringify({
      action: `tool.${index}`, outcome: 'finished', tool: 'read_file', timestamp: new Date().toISOString(),
    })).join('\n') + '\n')
    appendAuditEvent(root, { action: `tool.${MAX_AUDIT_ENTRIES + 24}`, outcome: 'finished', tool: 'read_file' })
    fs.appendFileSync(file, '{malformed}\n')
    const events = await readAuditEvents(root)
    expect(events.length).toBeLessThanOrEqual(MAX_AUDIT_ENTRIES)
    expect(events[events.length - 1]?.action).toBe(`tool.${MAX_AUDIT_ENTRIES + 24}`)
  })

  it('rotates by byte size while preserving the newest redacted record', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-audit-bytes-'))
    roots.push(root)
    for (let index = 0; index < 300; index += 1) {
      appendAuditEvent(root, {
        action: `tool.${index}`,
        outcome: 'finished',
        tool: 'run_command',
        reasonCode: `secret=should-not-persist-${index}-${'x'.repeat(400)}`,
        targetCount: index,
      })
    }
    const file = path.join(root, AUDIT_DIRECTORY, AUDIT_FILE)
    expect(fs.statSync(file).size).toBeLessThanOrEqual(1_000_000)
    const events = await readAuditEvents(root)
    expect(events[events.length - 1]?.action).toBe('tool.299')
    expect(fs.readFileSync(file, 'utf8')).not.toContain('should-not-persist')
  })
})
