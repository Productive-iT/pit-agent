// @vitest-environment node
/** Settings IPC persona normalization; all filesystem and keychain operations are mocked. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<any>>(),
  available: vi.fn(() => false),
  encrypt: vi.fn(() => Buffer.from('encrypted-by-os')),
  read: vi.fn(async (): Promise<any> => { throw new Error('no saved settings') }),
  write: vi.fn(async (_path: string, _value: string) => {}),
  rename: vi.fn(async () => {}),
}))

vi.mock('electron', () => ({
  app: { getPath: () => 'C:/mock-profile', getAppPath: () => 'C:/mock-app', isPackaged: false },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => Promise<any>) => mocks.handlers.set(channel, handler) },
  safeStorage: { isEncryptionAvailable: mocks.available, encryptString: mocks.encrypt, decryptString: vi.fn(), getSelectedStorageBackend: () => 'gnome_libsecret' },
}))
vi.mock('fs', () => ({ default: { promises: { readFile: mocks.read, writeFile: mocks.write, rename: mocks.rename }, existsSync: () => false } }))
vi.mock('../browserTool', () => ({ closeBrowserSessions: vi.fn() }))

import { registerSettingsHandlers } from '../handlers/settings'
import { setActiveWorkspaceRegistry } from '../lib/workspaceRegistry'
import { MAX_PERSONAS, MAX_PERSONA_INSTRUCTIONS_CHARS, MAX_PERSONA_NAME_CHARS, PERSONA_OFF_ID } from '../../src/lib/personas'

function rawPersonas() {
  return [
    { id: ' p1 ', name: '  Reviewer  ', instructions: '  Lead with risk.  ' },
    { id: 'long', name: 'n'.repeat(MAX_PERSONA_NAME_CHARS + 20), instructions: 'i'.repeat(MAX_PERSONA_INSTRUCTIONS_CHARS + 200) },
    { id: 'blank', name: 'Blank', instructions: '   ' },
    { id: 'dup', name: 'First', instructions: 'a' },
    { id: 'dup', name: 'Second', instructions: 'b' },
    { id: '', name: 'Missing id', instructions: 'x' },
    ...Array.from({ length: MAX_PERSONAS }, (_, index) => ({ id: `extra-${index}`, name: `Extra ${index}`, instructions: 'x' })),
  ]
}

function expectNormalizedPersonas(personas: Array<{ id: string; name: string; instructions: string }>) {
  expect(personas).toHaveLength(MAX_PERSONAS)
  expect(personas[0]).toEqual({ id: 'p1', name: 'Reviewer', instructions: 'Lead with risk.' })
  expect(personas[1].name).toHaveLength(MAX_PERSONA_NAME_CHARS)
  expect(personas[1].instructions).toHaveLength(MAX_PERSONA_INSTRUCTIONS_CHARS)
  expect(personas.filter((persona) => persona.id === 'dup')).toEqual([{ id: 'dup', name: 'First', instructions: 'a' }])
  expect(personas.some((persona) => persona.name === 'Missing id')).toBe(false)
  expect(personas.some((persona) => persona.id === 'blank')).toBe(false)
}

describe('settings IPC persona normalization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    setActiveWorkspaceRegistry(null)
    registerSettingsHandlers()
  })

  it('trims and caps personas on settings:save and resets an unknown activePersonaId', async () => {
    const save = mocks.handlers.get('settings:save')!
    expect(await save(null, { providers: [], workspacePath: '', personas: rawPersonas(), activePersonaId: 'missing' })).toEqual({ success: true })
    const saved = JSON.parse(mocks.write.mock.calls[0][1])
    expectNormalizedPersonas(saved.personas)
    expect(saved.activePersonaId).toBe('')
  })

  it('drops a blank-instructions persona and resets its activePersonaId on save and load', async () => {
    const personas = [{ id: 'blank', name: 'Blank', instructions: '   ' }]
    const save = mocks.handlers.get('settings:save')!
    expect(await save(null, { providers: [], workspacePath: '', personas, activePersonaId: 'blank' })).toEqual({ success: true })
    const saved = JSON.parse(mocks.write.mock.calls[0][1])
    expect(saved.personas).toEqual([])
    expect(saved.activePersonaId).toBe('')

    mocks.read.mockResolvedValueOnce(JSON.stringify({ providers: [], personas, activePersonaId: 'blank' }))
    const load = mocks.handlers.get('settings:load')!
    const loaded = await load(null)
    expect(loaded.personas).toEqual([])
    expect(loaded.activePersonaId).toBe('')
  })

  it('keeps a known activePersonaId on settings:save', async () => {
    const save = mocks.handlers.get('settings:save')!
    expect(await save(null, { providers: [], workspacePath: '', personas: [{ id: 'p1', name: 'Reviewer', instructions: 'Lead with risk.' }], activePersonaId: 'p1' })).toEqual({ success: true })
    const saved = JSON.parse(mocks.write.mock.calls[0][1])
    expect(saved.personas).toEqual([{ id: 'p1', name: 'Reviewer', instructions: 'Lead with risk.' }])
    expect(saved.activePersonaId).toBe('p1')
  })

  it('trims and caps personas on settings:load and resets an unknown activePersonaId', async () => {
    mocks.read.mockResolvedValueOnce(JSON.stringify({ providers: [], personas: rawPersonas(), activePersonaId: 'missing' }))
    const load = mocks.handlers.get('settings:load')!
    const loaded = await load(null)
    expectNormalizedPersonas(loaded.personas)
    expect(loaded.activePersonaId).toBe('')
  })

  it('keeps a known activePersonaId on settings:load', async () => {
    mocks.read.mockResolvedValueOnce(JSON.stringify({
      providers: [],
      personas: [{ id: 'p1', name: ' Reviewer ', instructions: ' Lead with risk. ' }],
      activePersonaId: 'p1',
    }))
    const load = mocks.handlers.get('settings:load')!
    const loaded = await load(null)
    expect(loaded.personas).toEqual([{ id: 'p1', name: 'Reviewer', instructions: 'Lead with risk.' }])
    expect(loaded.activePersonaId).toBe('p1')
  })

  it('normalizes per-workspace persona bindings on save and load', async () => {
    const personas = [{ id: 'p1', name: 'Reviewer', instructions: 'Lead with risk.' }]
    const save = mocks.handlers.get('settings:save')!
    const raw = {
      ' C:/repo ': 'p1',
      'C:/off': PERSONA_OFF_ID,
      'C:/missing': 'missing',
      'C:/blank': '',
      '  ': 'p1',
    }
    expect(await save(null, { providers: [], workspacePath: '', personas, activePersonaId: '', workspacePersonas: raw })).toEqual({ success: true })
    const saved = JSON.parse(mocks.write.mock.calls[0][1])
    expect(saved.workspacePersonas).toEqual({ 'c:/repo': 'p1', 'c:/off': PERSONA_OFF_ID })

    mocks.read.mockResolvedValueOnce(JSON.stringify({
      providers: [],
      personas,
      activePersonaId: '',
      workspacePersonas: { 'C:/repo': 'p1', 'C:\\named': PERSONA_OFF_ID, 'C:/bad': 'missing' },
    }))
    const load = mocks.handlers.get('settings:load')!
    const loaded = await load(null)
    expect(loaded.workspacePersonas).toEqual({ 'c:/repo': 'p1', 'c:/named': PERSONA_OFF_ID })
  })
})
