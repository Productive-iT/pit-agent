// @vitest-environment node
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MAX_REPO_MCP_CONFIG_BYTES,
  approveRepoMcpWorkspace,
  clearActiveRepoMcpServers,
  loadRepoMcpApprovals,
  normalizeWorkspaceKey,
  parseRepoMcpConfig,
  planRepoMcpAccess,
  readRepoMcpConfig,
  repoMcpApprovalFile,
  resolveMcpServerForTool,
  revokeRepoMcpWorkspace,
} from '../repoMcpConfig'

let root: string
let outside: string
let userData: string
let approvalFile: string

function writeRepoConfig(content: string): string {
  const dir = path.join(root, '.agents')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'mcp.json')
  fs.writeFileSync(file, content, 'utf8')
  return file
}

function configJson(servers: unknown[]): string {
  return JSON.stringify({ servers }, null, 2)
}

const docsServer = { id: 'docs', name: 'Docs', transport: 'http', url: 'http://127.0.0.1:4312/mcp' }
const apiServer = { id: 'api', name: 'API', transport: 'stdio', command: 'node', args: ['tools/api.mjs'], timeoutMs: 5_000 }

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-repo-mcp-root-'))
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-repo-mcp-outside-'))
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-repo-mcp-profile-'))
  approvalFile = repoMcpApprovalFile(userData)
})

afterEach(() => {
  for (const dir of [root, outside, userData]) fs.rmSync(dir, { recursive: true, force: true })
})

describe('.agents/mcp.json parsing', () => {
  it('accepts valid stdio, http, and sse servers and normalizes defaults', () => {
    const parsed = parseRepoMcpConfig(configJson([
      docsServer,
      apiServer,
      { id: 'events', name: 'Events', transport: 'sse', url: 'http://127.0.0.1:4313/events', enabled: false },
    ]))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.servers).toHaveLength(3)
    expect(parsed.servers[0]).toMatchObject({ id: 'docs', name: 'Docs', transport: 'http', url: 'http://127.0.0.1:4312/mcp', enabled: true })
    expect(parsed.servers[1]).toMatchObject({ id: 'api', command: 'node', args: ['tools/api.mjs'], timeoutMs: 5_000 })
    expect(parsed.servers[2]).toMatchObject({ id: 'events', transport: 'sse', enabled: false })
  })

  it('rejects malformed JSON, unknown fields, duplicate ids, and invalid servers', () => {
    expect(parseRepoMcpConfig('{ not json')).toMatchObject({ ok: false, error: expect.stringMatching(/not valid JSON/i) })
    expect(parseRepoMcpConfig('[]')).toMatchObject({ ok: false, error: expect.stringMatching(/JSON object/) })
    expect(parseRepoMcpConfig(configJson([]))).toMatchObject({ ok: false, error: expect.stringMatching(/no servers/) })
    expect(parseRepoMcpConfig(JSON.stringify({ servers: [docsServer], extra: true }))).toMatchObject({ ok: false, error: expect.stringMatching(/unsupported field "extra"/) })
    expect(parseRepoMcpConfig(configJson([docsServer, docsServer]))).toMatchObject({ ok: false, error: expect.stringMatching(/repeats the server id/) })
    expect(parseRepoMcpConfig(configJson([{ ...docsServer, transport: 'websocket' }]))).toMatchObject({ ok: false, error: expect.stringMatching(/unsupported transport/) })
    expect(parseRepoMcpConfig(configJson([{ ...docsServer, secret: 'x' }]))).toMatchObject({ ok: false, error: expect.stringMatching(/unsupported field "secret"/) })
    expect(parseRepoMcpConfig(configJson([{ id: 'bad', name: 'Bad', transport: 'http', url: 'http://user:pass@127.0.0.1:4312/mcp' }]))).toMatchObject({ ok: false, error: expect.stringMatching(/credential-free/) })
    expect(parseRepoMcpConfig(configJson([{ id: 'bad', name: 'Bad', transport: 'stdio', command: 'node', args: [1] }]))).toMatchObject({ ok: false, error: expect.stringMatching(/non-string/) })
    expect(parseRepoMcpConfig(configJson([{ id: 'bad', name: 'Bad', transport: 'stdio', url: 'http://127.0.0.1:4312' }]))).toMatchObject({ ok: false, error: expect.stringMatching(/stdio/) })
    const tooMany = Array.from({ length: 21 }, (_, index) => ({ id: `s${index}`, transport: 'http', url: 'http://127.0.0.1:4312/mcp' }))
    expect(parseRepoMcpConfig(configJson(tooMany))).toMatchObject({ ok: false, error: expect.stringMatching(/more than 20 servers/) })
  })
})

describe('.agents/mcp.json discovery and bounds', () => {
  it('returns exists=false when the workspace has no config', async () => {
    await expect(readRepoMcpConfig(root)).resolves.toMatchObject({ exists: false, valid: false, servers: [] })
    await expect(planRepoMcpAccess(approvalFile, root, [])).resolves.toMatchObject({
      approved: false,
      approvedServers: [],
      blockedReason: null,
      status: { exists: false, relativePath: '.agents/mcp.json' },
    })
  })

  it('reads a valid file and computes its SHA-256 hash', async () => {
    const content = configJson([docsServer])
    writeRepoConfig(content)
    const read = await readRepoMcpConfig(root)
    expect(read).toMatchObject({ exists: true, valid: true, servers: [{ id: 'docs' }] })
    expect(read.hash).toBe(crypto.createHash('sha256').update(content).digest('hex'))
  })

  it('fails closed for malformed and oversized files with a clear error', async () => {
    writeRepoConfig('{ broken')
    await expect(readRepoMcpConfig(root)).resolves.toMatchObject({
      exists: true,
      valid: false,
      error: expect.stringMatching(/not valid JSON/),
    })
    const oversized = `${configJson([docsServer])}${' '.repeat(MAX_REPO_MCP_CONFIG_BYTES)}`
    writeRepoConfig(oversized)
    const read = await readRepoMcpConfig(root)
    expect(read).toMatchObject({ exists: true, valid: false })
    expect(read.error).toMatch(/64 KB size limit/)
    const plan = await planRepoMcpAccess(approvalFile, root, [])
    expect(plan).toMatchObject({ approved: false, approvedServers: [] })
    expect(plan.blockedReason).toMatch(/64 KB size limit/)
  })

  it('rejects a .agents directory or file that escapes the workspace through a symlink or junction', async () => {
    fs.writeFileSync(path.join(outside, 'mcp.json'), configJson([docsServer]), 'utf8')
    fs.symlinkSync(outside, path.join(root, '.agents'), process.platform === 'win32' ? 'junction' : 'dir')
    const read = await readRepoMcpConfig(root)
    expect(read).toMatchObject({ exists: true, valid: false })
    expect(read.error).toMatch(/outside the active workspace/)
    const plan = await planRepoMcpAccess(approvalFile, root, [])
    expect(plan.approved).toBe(false)
    expect(plan.blockedReason).toMatch(/outside the active workspace/)
  })

  it('returns no workspace status when no active workspace is open', async () => {
    await expect(planRepoMcpAccess(approvalFile, null, [])).resolves.toMatchObject({
      approved: false,
      status: { workspace: null, exists: false, approved: false, stale: false, servers: [] },
    })
  })
})

describe('hash-pinned per-workspace approval', () => {
  it('blocks repo servers until the current file hash is approved', async () => {
    writeRepoConfig(configJson([docsServer, apiServer]))
    const read = await readRepoMcpConfig(root)
    const before = await planRepoMcpAccess(approvalFile, root, [])
    expect(before).toMatchObject({ approved: false, approvedServers: [] })
    expect(before.status).toMatchObject({ exists: true, valid: true, approved: false, stale: false, hash: read.hash })
    expect(before.status.servers.map((server) => server.id)).toEqual(['repo.docs', 'repo.api'])
    expect(before.blockedReason).toMatch(/not approved/)
    await expect(resolveMcpServerForTool({
      approvalFile, workspace: root, manual: { enabled: true, servers: [] }, serverId: 'repo.docs',
    })).resolves.toMatchObject({ error: expect.stringMatching(/not approved/) })

    await approveRepoMcpWorkspace(approvalFile, root, read.hash!)
    const after = await planRepoMcpAccess(approvalFile, root, [])
    expect(after.approved).toBe(true)
    expect(after.status).toMatchObject({ approved: true, stale: false })
    expect(after.status.approvedAt).toEqual(expect.any(Number))
    expect(after.approvedServers.map((server) => server.id)).toEqual(['repo.docs', 'repo.api'])
    const resolved = await resolveMcpServerForTool({
      approvalFile, workspace: root, manual: { enabled: true, servers: [] }, serverId: 'repo.docs',
    })
    expect('error' in resolved).toBe(false)
    if ('error' in resolved) return
    expect(resolved.source).toBe('repo')
    expect(resolved.settings.servers?.map((server) => server.id)).toEqual(['repo.docs', 'repo.api'])
  })

  it('makes approval stale when .agents/mcp.json changes', async () => {
    writeRepoConfig(configJson([docsServer]))
    const first = await readRepoMcpConfig(root)
    await approveRepoMcpWorkspace(approvalFile, root, first.hash!)
    await expect(planRepoMcpAccess(approvalFile, root, [])).resolves.toMatchObject({ approved: true })

    writeRepoConfig(configJson([docsServer, apiServer]))
    const changed = await planRepoMcpAccess(approvalFile, root, [])
    expect(changed).toMatchObject({ approved: false, approvedServers: [] })
    expect(changed.status).toMatchObject({ approved: false, stale: true })
    expect(changed.blockedReason).toMatch(/changed after approval/)
    await expect(resolveMcpServerForTool({
      approvalFile, workspace: root, manual: { enabled: true, servers: [] }, serverId: 'repo.docs',
    })).resolves.toMatchObject({ error: expect.stringMatching(/changed after approval/) })

    const second = await readRepoMcpConfig(root)
    await approveRepoMcpWorkspace(approvalFile, root, second.hash!)
    await expect(planRepoMcpAccess(approvalFile, root, [])).resolves.toMatchObject({ approved: true, status: { stale: false } })
  })

  it('keys approval by normalized workspace path so trailing separators reuse the same record', async () => {
    writeRepoConfig(configJson([docsServer]))
    const read = await readRepoMcpConfig(root)
    await approveRepoMcpWorkspace(approvalFile, `${root}${path.sep}`, read.hash!)
    const stored = await loadRepoMcpApprovals(approvalFile)
    expect(stored.approvals[normalizeWorkspaceKey(root)]).toMatchObject({ configHash: read.hash })
    await expect(planRepoMcpAccess(approvalFile, root, [])).resolves.toMatchObject({ approved: true })
  })

  it('revokes approval and clears active repo server tracking', async () => {
    writeRepoConfig(configJson([docsServer, apiServer]))
    const read = await readRepoMcpConfig(root)
    await approveRepoMcpWorkspace(approvalFile, root, read.hash!)
    await resolveMcpServerForTool({ approvalFile, workspace: root, manual: { enabled: true, servers: [] }, serverId: 'repo.docs' })
    expect(clearActiveRepoMcpServers(root)).toEqual(['repo.docs'])
    expect(clearActiveRepoMcpServers(root)).toEqual([])

    await resolveMcpServerForTool({ approvalFile, workspace: root, manual: { enabled: true, servers: [] }, serverId: 'repo.api' })
    await expect(revokeRepoMcpWorkspace(approvalFile, root)).resolves.toBe(true)
    expect(clearActiveRepoMcpServers(root)).toEqual(['repo.api'])
    await expect(loadRepoMcpApprovals(approvalFile)).resolves.toMatchObject({ approvals: {} })
    await expect(planRepoMcpAccess(approvalFile, root, [])).resolves.toMatchObject({ approved: false, approvedServers: [] })
  })

  it('treats a corrupt approval file as empty', async () => {
    fs.writeFileSync(approvalFile, '{ broken', 'utf8')
    await expect(loadRepoMcpApprovals(approvalFile)).resolves.toEqual({ version: 1, approvals: {} })
  })
})

describe('coexistence with manual Settings MCP servers', () => {
  it('keeps manual servers working and gives colliding repo servers a distinct id', async () => {
    writeRepoConfig(configJson([docsServer, apiServer]))
    const manual = {
      enabled: true,
      servers: [
        { id: 'repo.docs', name: 'Manual Docs', transport: 'http' as const, url: 'http://127.0.0.1:5000/mcp' },
        { id: 'manual', name: 'Manual', transport: 'http' as const, url: 'http://127.0.0.1:5001/mcp' },
      ],
    }
    await expect(resolveMcpServerForTool({
      approvalFile, workspace: root, manual, serverId: 'manual',
    })).resolves.toMatchObject({ source: 'manual', serverId: 'manual' })

    const read = await readRepoMcpConfig(root)
    await approveRepoMcpWorkspace(approvalFile, root, read.hash!)
    const plan = await planRepoMcpAccess(approvalFile, root, manual.servers)
    expect(plan.status.servers.map((server) => server.id)).toEqual(['repo.2.docs', 'repo.api'])
    expect(plan.approvedServers.map((server) => server.id)).toEqual(['repo.2.docs', 'repo.api'])

    const manualResolved = await resolveMcpServerForTool({
      approvalFile, workspace: root, manual, serverId: 'repo.docs',
    })
    expect(manualResolved).toMatchObject({ source: 'manual', serverId: 'repo.docs' })
    if ('error' in manualResolved) return
    expect(manualResolved.settings.servers?.map((server) => server.id)).toEqual(['repo.docs', 'manual', 'repo.2.docs', 'repo.api'])

    const repoResolved = await resolveMcpServerForTool({
      approvalFile, workspace: root, manual, serverId: 'repo.api',
    })
    expect('error' in repoResolved).toBe(false)
    if ('error' in repoResolved) return
    expect(repoResolved.source).toBe('repo')
  })

  it('blocks disabled repo servers and reserved repo ids without a workspace config', async () => {
    writeRepoConfig(configJson([{ ...docsServer, enabled: false }]))
    const read = await readRepoMcpConfig(root)
    await approveRepoMcpWorkspace(approvalFile, root, read.hash!)
    const plan = await planRepoMcpAccess(approvalFile, root, [])
    expect(plan.approved).toBe(true)
    expect(plan.approvedServers).toEqual([])
    await expect(resolveMcpServerForTool({
      approvalFile, workspace: root, manual: { enabled: true, servers: [] }, serverId: 'repo.docs',
    })).resolves.toMatchObject({ error: expect.stringMatching(/disabled/) })
    await expect(resolveMcpServerForTool({
      approvalFile, workspace: null, manual: { enabled: true, servers: [] }, serverId: 'repo.docs',
    })).resolves.toMatchObject({ error: expect.stringMatching(/not available/) })
  })
})
