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
    for (let index = 0; index < MAX_AUDIT_ENTRIES + 25; index += 1) {
      appendAuditEvent(root, { action: `tool.${index}`, outcome: 'finished', tool: 'read_file' })
    }
    const file = path.join(root, AUDIT_DIRECTORY, AUDIT_FILE)
    fs.appendFileSync(file, '{malformed}\n')
    const events = await readAuditEvents(root)
    expect(events.length).toBeLessThanOrEqual(MAX_AUDIT_ENTRIES)
    expect(events[events.length - 1]?.action).toBe(`tool.${MAX_AUDIT_ENTRIES + 24}`)
  })
})
