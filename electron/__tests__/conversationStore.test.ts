// @vitest-environment node
/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  deleteConversation,
  isValidSessionId,
  listConversations,
  normalizeConversation,
  readConversation,
  redactSecrets,
  saveConversation,
} from '../conversationStore'

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-conv-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const msg = (id: string, role: 'user' | 'assistant' | 'system', content: string, timestamp = 1_700_000_000_000) =>
  ({ id, role, content, timestamp })

describe('conversationStore', () => {
  it('saves and lists a conversation, newest first', async () => {
    await saveConversation(dir, { id: 'session-a', messages: [msg('1', 'user', 'First chat')] })
    await new Promise((r) => setTimeout(r, 5))
    await saveConversation(dir, { id: 'session-b', messages: [msg('1', 'user', 'Second chat')] })

    const list = await listConversations(dir)
    expect(list.map((c) => c.id)).toEqual(['session-b', 'session-a'])
    expect(list[0]).toMatchObject({ version: 2, title: 'Second chat' })
  })

  it('keeps the per-chat persona binding on disk and drops a cleared binding', async () => {
    await saveConversation(dir, { id: 'session-persona', messages: [msg('1', 'user', 'Hi')], personaId: '  persona-risk  ' })
    const [listed] = await listConversations(dir)
    expect(listed.personaId).toBe('persona-risk')
    expect((await readConversation(dir, 'session-persona'))?.personaId).toBe('persona-risk')

    await saveConversation(dir, { id: 'session-persona', messages: [msg('1', 'user', 'Hi')], personaId: '' })
    expect((await readConversation(dir, 'session-persona'))?.personaId).toBeUndefined()
  })

  it('repeated saves update the same session file instead of creating duplicates', async () => {
    const created = await saveConversation(dir, { id: 'session-x', createdAt: 1000, messages: [msg('1', 'user', 'Hi')] })
    await saveConversation(dir, {
      id: 'session-x',
      createdAt: created.createdAt,
      messages: [msg('1', 'user', 'Hi'), msg('2', 'assistant', 'Hello')],
    })

    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
    expect(files).toEqual(['session-x.json'])
    const [conv] = await listConversations(dir)
    expect(conv.messages).toHaveLength(2)
    expect(conv.createdAt).toBe(1000)
    expect(fs.readdirSync(dir).some((f) => f.endsWith('.tmp'))).toBe(false)
  })

  it('recovers listing and direct reads from the last-known-good backup', async () => {
    await saveConversation(dir, { id: 'session-backup', messages: [msg('1', 'user', 'recover me')] })
    await saveConversation(dir, { id: 'session-backup', messages: [msg('1', 'user', 'newer content')] })
    fs.writeFileSync(path.join(dir, 'session-backup.json'), '{ corrupt')

    expect((await listConversations(dir))[0].messages[0].content).toBe('recover me')
    expect((await readConversation(dir, 'session-backup'))?.messages[0].content).toBe('recover me')
  })

  it('lists the last atomic record when a forced kill leaves only the backup', async () => {
    await saveConversation(dir, { id: 'session-interrupted', messages: [msg('1', 'user', 'last good')] })
    await saveConversation(dir, { id: 'session-interrupted', messages: [msg('1', 'user', 'new edit')] })
    fs.unlinkSync(path.join(dir, 'session-interrupted.json'))

    expect((await listConversations(dir))[0].messages[0].content).toBe('last good')
  })

  it('deletes the file from disk and tolerates already-deleted sessions', async () => {
    await saveConversation(dir, { id: 'session-del', messages: [msg('1', 'user', 'bye')] })
    await saveConversation(dir, { id: 'session-del', messages: [msg('1', 'user', 'bye again')] })
    expect(fs.existsSync(path.join(dir, 'session-del.json.bak'))).toBe(true)
    expect(await deleteConversation(dir, 'session-del')).toBe(true)
    expect(fs.existsSync(path.join(dir, 'session-del.json'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'session-del.json.bak'))).toBe(false)
    expect(await deleteConversation(dir, 'session-del')).toBe(false)
    expect(await listConversations(dir)).toEqual([])
  })

  it('rejects ids that could escape the conversations folder', async () => {
    expect(isValidSessionId('../settings')).toBe(false)
    expect(isValidSessionId('a/b')).toBe(false)
    await expect(saveConversation(dir, { id: '../evil', messages: [msg('1', 'user', 'x')] })).rejects.toThrow()
    await expect(deleteConversation(dir, '..\\settings')).rejects.toThrow()
  })

  it('rejects the reserved folder store id in any letter case', async () => {
    // store.json and its backups share the conversations folder with <id>.json chats.
    for (const id of ['store', 'Store', 'STORE', 'sToRe', 'store.json', 'store.json.v1.bak', 'Store.json.v1.bak']) {
      expect(isValidSessionId(id)).toBe(false)
    }
    for (const id of ['store', 'STORE']) {
      await expect(saveConversation(dir, { id, messages: [msg('1', 'user', 'x')] })).rejects.toThrow('Invalid session id')
      await expect(readConversation(dir, id)).rejects.toThrow('Invalid session id')
      await expect(deleteConversation(dir, id)).rejects.toThrow('Invalid session id')
    }
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('skips corrupt files and loads legacy { messages, taskId } files', async () => {
    fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json')
    fs.writeFileSync(path.join(dir, 'empty.json'), JSON.stringify({ messages: [] }))
    fs.writeFileSync(path.join(dir, 'weird.json'), JSON.stringify(['not', 'an', 'object']))
    fs.writeFileSync(
      path.join(dir, '1700000000000.json'),
      JSON.stringify({ taskId: 'old', messages: [msg('1', 'user', 'Legacy question'), { role: 'tool', content: 5 }] })
    )

    const list = await listConversations(dir)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: '1700000000000', title: 'Legacy question', createdAt: 1_700_000_000_000 })
    expect(list[0].messages).toHaveLength(1)
  })

  it('returns an empty list when the folder does not exist yet', async () => {
    expect(await listConversations(path.join(dir, 'missing'))).toEqual([])
  })

  it('never writes configured API keys or common key formats to disk', async () => {
    const configured = 'custom-provider-key-1234567890'
    const fakeGroq = 'gsk_' + 'x'.repeat(32)
    const fakeOpenAI = 'sk-proj-' + 'y'.repeat(24)
    const fakeGoogle = 'AIza' + 'z'.repeat(34)
    await saveConversation(
      dir,
      {
        id: 'session-secret',
        messages: [
          msg('1', 'user', `my key is ${configured} and ${fakeGroq}`),
          msg('2', 'assistant', `also ${fakeOpenAI} and ${fakeGoogle}`),
        ],
      },
      [configured, 'ollama']
    )
    const raw = fs.readFileSync(path.join(dir, 'session-secret.json'), 'utf-8')
    expect(raw).not.toContain(configured)
    expect(raw).not.toMatch(/gsk_|sk-proj-|AIza/)
    expect(raw).toContain('[redacted-key]')
  })

  it('redactSecrets ignores short placeholders like local provider keys', () => {
    expect(redactSecrets('use ollama locally', ['ollama'])).toBe('use ollama locally')
  })

  it('stores resumable state, pins, and summaries while redacting secrets', async () => {
    const secret = 'custom-secret-key-123456789'
    await saveConversation(dir, {
      id: 'session-resume',
      pinned: true,
      summary: `worked with ${secret}`,
      resume: { workspacePath: '/repo', toolExecutions: [{ resultSummary: secret }] },
      messages: [msg('1', 'user', 'continue')],
    }, [secret])
    const [saved] = await listConversations(dir)
    expect(saved).toMatchObject({ version: 2, pinned: true, summary: 'worked with [redacted-key]' })
    expect(JSON.stringify(saved.resume)).not.toContain(secret)
  })

  it('does not persist provider credentials or launch commands in resume state', async () => {
    await saveConversation(dir, {
      id: 'session-safe-resume',
      resume: {
        providerId: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'short-secret-that-must-not-persist',
        providers: [{ id: 'groq', apiKey: 'another-secret' }],
        launchCommand: 'npm run dev',
        checklistState: { setupChecklistDismissed: true },
      },
      messages: [msg('1', 'user', 'continue')],
    })

    const saved = await readConversation(dir, 'session-safe-resume')
    expect(saved?.resume).toMatchObject({
      providerId: 'groq',
      model: 'llama-3.3-70b-versatile',
      checklistState: { setupChecklistDismissed: true },
    })
    expect(JSON.stringify(saved?.resume)).not.toContain('apiKey')
    expect(JSON.stringify(saved?.resume)).not.toContain('launchCommand')
    expect(JSON.stringify(saved?.resume)).not.toContain('providers')
  })

  it('round-trips workspace and verification state for restart recovery', async () => {
    await saveConversation(dir, {
      id: 'session-rich-resume',
      messages: [msg('1', 'user', 'continue the edit')],
      resume: {
        workspacePath: '/repo',
        tasks: [{ id: 'task-1', status: 'running' }],
        toolExecutions: [{ name: 'read_file', ok: true, resultSummary: 'loaded' }],
        lastVerification: { ok: true },
        checklistState: { setupChecklistDismissed: true },
      },
    })
    const saved = await readConversation(dir, 'session-rich-resume')
    expect(saved?.resume).toMatchObject({
      workspacePath: '/repo',
      tasks: [{ id: 'task-1', status: 'running' }],
      lastVerification: { ok: true },
      checklistState: { setupChecklistDismissed: true },
    })
    expect(saved?.resume?.toolExecutions).toEqual([{ name: 'read_file', ok: true, resultSummary: 'loaded' }])
  })

  it('keeps pinned and summary metadata after a restart read', async () => {
    await saveConversation(dir, {
      id: 'session-metadata',
      title: 'Resume this task',
      pinned: true,
      summary: 'A bounded handoff summary',
      messages: [msg('1', 'user', 'continue')],
    })
    const saved = await readConversation(dir, 'session-metadata')
    expect(saved).toMatchObject({ title: 'Resume this task', pinned: true, summary: 'A bounded handoff summary' })
  })

  it('round-trips bounded, redacted agent activity with saved chat messages', async () => {
    const secret = 'activity-test-secret-value'
    const activity = {
      id: 'run-session-activity', startedAt: 10, updatedAt: 20, status: 'done', durationMs: 10,
      steps: [{
        id: 'step-1', kind: 'tool', label: 'Running npm test', status: 'done', startedAt: 11,
        finishedAt: 20, durationMs: 9, toolName: 'run_command', details: `finished with ${secret}`,
      }],
    }
    await saveConversation(dir, {
      id: 'session-activity',
      messages: [msg('user-1', 'user', 'check it'), { ...msg('assistant-1', 'assistant', 'Done'), activity }],
    }, [secret])

    const saved = await readConversation(dir, 'session-activity')
    expect(saved?.messages[1].activity).toMatchObject({ id: 'run-session-activity', status: 'done', steps: [{ label: 'Running npm test', status: 'done' }] })
    expect(saved?.messages[1].activity?.steps[0].details).not.toContain(secret)
    expect(fs.readFileSync(path.join(dir, 'session-activity.json'), 'utf8')).not.toContain(secret)
  })

  it('keeps legacy messages without an activity field valid', () => {
    const legacy = normalizeConversation({ messages: [msg('old-user', 'user', 'continue'), msg('old-answer', 'assistant', 'previous answer')] }, 'session-old-activity', 42)
    expect(legacy?.messages).toHaveLength(2)
    expect(legacy?.messages[1]).toMatchObject({ id: 'old-answer', content: 'previous answer' })
    expect(legacy?.messages[1]).not.toHaveProperty('activity')
  })

  it('keeps the original creation time while updating the resume record', async () => {
    const first = await saveConversation(dir, {
      id: 'session-created-time',
      createdAt: 1234,
      messages: [msg('1', 'user', 'first')],
    })
    await saveConversation(dir, {
      id: 'session-created-time',
      createdAt: first.createdAt,
      messages: [msg('1', 'user', 'first'), msg('2', 'assistant', 'continue')],
      resume: { workspacePath: '/repo', tasks: [{ id: 'task-2', status: 'queued' }] },
    })
    const saved = await readConversation(dir, 'session-created-time')
    expect(saved?.createdAt).toBe(1234)
    expect(saved?.messages).toHaveLength(2)
    expect(saved?.resume).toMatchObject({ workspacePath: '/repo', tasks: [{ id: 'task-2', status: 'queued' }] })
  })

  it('ignores malformed resume values instead of crashing restart hydration', async () => {
    const saved = normalizeConversation({ messages: [msg('1', 'user', 'continue')], resume: [] }, 'session-invalid-resume', 42)
    expect(saved?.resume).toBeUndefined()
    expect(saved?.messages).toHaveLength(1)
  })

  it('saves and restores branches with the active branch while legacy flat sessions still load', async () => {
    await saveConversation(dir, {
      id: 'session-branched',
      messages: [msg('u-1', 'user', 'Edited question'), msg('a-1', 'assistant', 'Fresh answer')],
      branches: [
        { id: 'main', label: 'Main', createdAt: 1000, messages: [msg('u-1', 'user', 'Original'), msg('a-1', 'assistant', 'Old answer')] },
        {
          id: 'branch-2', label: 'Edit: Edited question', parentBranchId: 'main', forkedFromMessageId: 'u-1', createdAt: 2000,
          messages: [msg('u-1', 'user', 'Edited question'), msg('a-1', 'assistant', 'Fresh answer')],
        },
      ],
      activeBranchId: 'branch-2',
    })

    const saved = await readConversation(dir, 'session-branched')
    expect(saved?.activeBranchId).toBe('branch-2')
    expect(saved?.branches).toHaveLength(2)
    expect(saved?.branches?.[0]).toMatchObject({ id: 'main', label: 'Main' })
    expect(saved?.branches?.[1]).toMatchObject({ id: 'branch-2', parentBranchId: 'main', forkedFromMessageId: 'u-1' })
    expect(saved?.branches?.[1].messages.map((m) => m.content)).toEqual(['Edited question', 'Fresh answer'])

    const legacy = normalizeConversation({ messages: [msg('u-1', 'user', 'Legacy question')] }, 'session-legacy', 42)
    expect(legacy?.branches).toBeUndefined()
    expect(legacy?.activeBranchId).toBeUndefined()
    expect(legacy?.messages[0].content).toBe('Legacy question')
  })

  it('drops invalid branches, falls back to an existing active branch, and redacts secrets inside branches', async () => {
    const secret = 'gsk_' + 'q'.repeat(32)
    await saveConversation(dir, {
      id: 'session-branch-secret',
      messages: [msg('u-1', 'user', 'main')],
      branches: [
        { id: 'main', label: 'Main', messages: [msg('u-1', 'user', 'main')] },
        { id: 'branch-2', label: 'Leak', messages: [msg('u-2', 'user', `use ${secret}`)] },
        { id: 'empty', label: 'Empty', messages: [] },
      ],
      activeBranchId: 'missing-branch',
    })

    const saved = await readConversation(dir, 'session-branch-secret')
    expect(saved?.branches?.map((branch) => branch.id)).toEqual(['main', 'branch-2'])
    expect(saved?.activeBranchId).toBe('main')
    expect(JSON.stringify(saved?.branches)).not.toContain(secret)
    expect(saved?.branches?.[1].messages[0].content).toContain('[redacted-key]')
  })

  it('normalizeConversation drops invalid messages and returns null when nothing is left', () => {
    expect(normalizeConversation({ messages: [{ role: 'user' }] }, 'ok-id', 1)).toBeNull()
    expect(normalizeConversation(null, 'ok-id', 1)).toBeNull()
    const conv = normalizeConversation({ messages: [{ role: 'user', content: 'x', timestamp: 'bad' }] }, 'ok-id', 42)
    expect(conv?.messages[0]).toMatchObject({ id: 'ok-id-0', timestamp: 42 })
  })

  it('saves and reloads the winner compared record, redacts keys in replies, and leaves old chats unaffected', async () => {
    const secret = 'gsk_' + 'r'.repeat(32)
    await saveConversation(dir, {
      id: 'session-compared',
      messages: [
        msg('u-1', 'user', 'Compare this prompt'),
        {
          id: 'a-1', role: 'assistant', content: 'Winner reply', timestamp: 1_700_000_002_000,
          compared: [
            { providerId: 'ollama', model: 'alpha', content: 'Winner reply', status: 'done', firstTokenMs: 12, totalMs: 40, inputTokens: 5, outputTokens: 3, cost: 0, winner: true },
            { providerId: 'groq', model: 'remote-one', content: `Loser leaks ${secret}`, status: 'done', firstTokenMs: 30, totalMs: 80, inputTokens: 5, outputTokens: 4, cost: 0.0002 },
            { providerId: 'lmstudio', model: 'beta', content: '', status: 'error', error: 'API error (500): bad' },
          ],
        },
      ],
    })
    const saved = await readConversation(dir, 'session-compared')
    expect(saved?.messages[1].content).toBe('Winner reply')
    const compared = saved?.messages[1].compared
    expect(compared).toHaveLength(3)
    expect(compared?.[0]).toMatchObject({ providerId: 'ollama', model: 'alpha', winner: true, status: 'done', firstTokenMs: 12, totalMs: 40, inputTokens: 5, outputTokens: 3 })
    expect(compared?.[1].content).toContain('[redacted-key]')
    expect(compared?.[1].content).not.toContain(secret)
    expect(compared?.[2]).toMatchObject({ providerId: 'lmstudio', model: 'beta', status: 'error', error: 'API error (500): bad' })

    // Old chats without a compared record still load with no compared field.
    await saveConversation(dir, { id: 'session-plain', messages: [msg('u-1', 'user', 'Plain question')] })
    const plain = await readConversation(dir, 'session-plain')
    expect(plain?.messages[0].compared).toBeUndefined()
    const listed = await listConversations(dir)
    expect(listed.find((conv) => conv.id === 'session-compared')?.messages[1].compared?.[0].winner).toBe(true)
  })
})
