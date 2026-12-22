// @vitest-environment node
import fs from 'fs'
import http from 'node:http'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  userData: '',
  runtimeSettings: { mcp: { enabled: true, servers: [] as any[] }, permissionMode: 'ask-risky' },
}))

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => any) => { mocks.handlers.set(channel, handler) },
  },
}))
vi.mock('../handlers/settings', () => ({ loadRuntimeSettings: vi.fn(async () => mocks.runtimeSettings) }))

import { listMcpTools } from '../mcpClient'
import { registerRepoMcpHandlers } from '../handlers/repoMcp'
import { normalizeWorkspaceKey, resolveMcpServerForTool, repoMcpApprovalFile } from '../repoMcpConfig'
import type { McpServerConfig } from '../../src/types'

function fixtureServer(toolName: string): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += String(chunk)
    const payload = JSON.parse(body)
    const result = payload.method === 'tools/list'
      ? { tools: [{ name: toolName, description: `Fixture tool ${toolName}`, inputSchema: { type: 'object' } }] }
      : { content: [{ type: 'text', text: `echo:${payload.params.arguments.value}` }] }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result }))
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as any).port
      resolve({
        url: `http://127.0.0.1:${port}/mcp`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      })
    })
  })
}

let root: string
let activeWorkspace: string | null | undefined
let manualFixture: Awaited<ReturnType<typeof fixtureServer>>
let repoFixture: Awaited<ReturnType<typeof fixtureServer>>
let storedApprovals: string

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-repo-mcp-ipc-'))
  mocks.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-repo-mcp-ipc-profile-'))
  mocks.handlers.clear()
  activeWorkspace = root
  storedApprovals = path.join(mocks.userData, 'repo-mcp-approvals.json')

  manualFixture = await fixtureServer('manual_tool')
  repoFixture = await fixtureServer('repo_tool')
  const manual: McpServerConfig = { id: 'manual', name: 'Manual Server', transport: 'http', url: manualFixture.url, enabled: true }
  mocks.runtimeSettings = { mcp: { enabled: true, servers: [manual] }, permissionMode: 'ask-risky' }

  fs.mkdirSync(path.join(root, '.agents'), { recursive: true })
  fs.writeFileSync(path.join(root, '.agents', 'mcp.json'), JSON.stringify({
    servers: [{ id: 'docs', name: 'Repo Docs', transport: 'http', url: repoFixture.url }],
  }, null, 2), 'utf8')

  registerRepoMcpHandlers(() => activeWorkspace)
})

afterEach(async () => {
  await Promise.all([manualFixture.close(), repoFixture.close()])
  for (const dir of [root, mocks.userData]) fs.rmSync(dir, { recursive: true, force: true })
})

describe('repoMcp IPC approval flow with live MCP servers', () => {
  it('approve -> repo and manual servers list tools; revoke -> repo server disconnects and approval is cleared', async () => {
    const status = mocks.handlers.get('repoMcp:status')!
    const approve = mocks.handlers.get('repoMcp:approve')!
    const revoke = mocks.handlers.get('repoMcp:revoke')!

    const initial = await status({})
    expect(initial).toMatchObject({ exists: true, valid: true, approved: false, stale: false })
    expect(initial.servers).toMatchObject([{ id: 'repo.docs', name: 'Repo Docs', transport: 'http' }])

    // Before approval, the main-process gate blocks the repo server while manual servers still work.
    await expect(resolveMcpServerForTool({
      approvalFile: repoMcpApprovalFile(mocks.userData), workspace: activeWorkspace, manual: mocks.runtimeSettings.mcp, serverId: 'repo.docs',
    })).resolves.toMatchObject({ error: expect.stringMatching(/not approved/) })
    const manualBefore = await resolveMcpServerForTool({
      approvalFile: repoMcpApprovalFile(mocks.userData), workspace: activeWorkspace, manual: mocks.runtimeSettings.mcp, serverId: 'manual',
    })
    expect('error' in manualBefore).toBe(false)
    if ('error' in manualBefore) return
    await expect(listMcpTools(manualBefore.settings, 'manual')).resolves.toMatchObject([{ name: 'manual_tool' }])
    await expect(listMcpTools(manualBefore.settings, 'repo.docs')).rejects.toThrow()

    // One-time approval pins the current file hash.
    const approved = await approve({})
    expect(approved).toMatchObject({ success: true, status: { approved: true, stale: false } })
    expect(approved.status.approvedAt).toEqual(expect.any(Number))
    expect(JSON.parse(fs.readFileSync(storedApprovals, 'utf8')).approvals[normalizeWorkspaceKey(root)].configHash).toBe(initial.hash)

    // After approval, repo and manual servers both connect and list tools through the merged settings.
    const repoResolved = await resolveMcpServerForTool({
      approvalFile: repoMcpApprovalFile(mocks.userData), workspace: activeWorkspace, manual: mocks.runtimeSettings.mcp, serverId: 'repo.docs',
    })
    expect('error' in repoResolved).toBe(false)
    if ('error' in repoResolved) return
    expect(repoResolved.source).toBe('repo')
    expect(repoResolved.settings.servers?.map((server) => server.id)).toEqual(['manual', 'repo.docs'])
    await expect(listMcpTools(repoResolved.settings, 'repo.docs')).resolves.toMatchObject([{ name: 'repo_tool', description: 'Fixture tool repo_tool' }])
    await expect(listMcpTools(repoResolved.settings, 'manual')).resolves.toMatchObject([{ name: 'manual_tool' }])

    // Revoke clears the stored approval and reports the active repo server as disconnected.
    const revoked = await revoke({})
    expect(revoked).toMatchObject({ success: true, disconnected: ['repo.docs'], status: { approved: false, stale: false } })
    await expect(revoke({})).resolves.toMatchObject({ success: true, disconnected: [] })
    expect(JSON.parse(fs.readFileSync(storedApprovals, 'utf8')).approvals).toEqual({})
    await expect(resolveMcpServerForTool({
      approvalFile: repoMcpApprovalFile(mocks.userData), workspace: activeWorkspace, manual: mocks.runtimeSettings.mcp, serverId: 'repo.docs',
    })).resolves.toMatchObject({ error: expect.stringMatching(/not approved/) })
  })

  it('ignores renderer-supplied workspace paths and uses only the main-process active workspace', async () => {
    const otherRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-repo-mcp-other-'))
    fs.mkdirSync(path.join(otherRoot, '.agents'))
    fs.writeFileSync(path.join(otherRoot, '.agents', 'mcp.json'), JSON.stringify({ servers: [{ id: 'other', name: 'Other', transport: 'http', url: 'http://127.0.0.1:9/mcp' }] }))
    try {
      const status = mocks.handlers.get('repoMcp:status')!
      const approve = mocks.handlers.get('repoMcp:approve')!
      activeWorkspace = null
      await expect(status({}, otherRoot)).resolves.toMatchObject({ workspace: null, exists: false })
      await expect(approve({}, otherRoot)).resolves.toMatchObject({ error: expect.stringMatching(/open a workspace first/i) })
      expect(fs.existsSync(storedApprovals)).toBe(false)

      activeWorkspace = root
      const approved = await approve({}, otherRoot)
      expect(approved).toMatchObject({ success: true, status: { workspace: root, approved: true } })
      const stored = JSON.parse(fs.readFileSync(storedApprovals, 'utf8'))
      expect(Object.keys(stored.approvals)).toEqual([normalizeWorkspaceKey(root)])
    } finally {
      fs.rmSync(otherRoot, { recursive: true, force: true })
    }
  })

  it('requires re-approval after the file changes and reports stale status', async () => {
    const approve = mocks.handlers.get('repoMcp:approve')!
    const status = mocks.handlers.get('repoMcp:status')!
    const first = await approve({})
    expect(first).toMatchObject({ success: true, status: { approved: true } })

    fs.writeFileSync(path.join(root, '.agents', 'mcp.json'), JSON.stringify({
      servers: [{ id: 'docs', name: 'Repo Docs', transport: 'http', url: repoFixture.url }, { id: 'extra', name: 'Extra', transport: 'http', url: 'http://127.0.0.1:9/mcp' }],
    }), 'utf8')
    await expect(status({})).resolves.toMatchObject({ exists: true, valid: true, approved: false, stale: true })
    await expect(resolveMcpServerForTool({
      approvalFile: repoMcpApprovalFile(mocks.userData), workspace: activeWorkspace, manual: mocks.runtimeSettings.mcp, serverId: 'repo.docs',
    })).resolves.toMatchObject({ error: expect.stringMatching(/changed after approval/) })
    const reapproved = await approve({})
    expect(reapproved).toMatchObject({ success: true, status: { approved: true, stale: false } })
  })

  it('fails closed with a clear error for invalid configs and rejects approval', async () => {
    fs.writeFileSync(path.join(root, '.agents', 'mcp.json'), JSON.stringify({ servers: [{ id: 'bad', transport: 'grpc', url: 'http://127.0.0.1:9' }] }), 'utf8')
    await expect(mocks.handlers.get('repoMcp:status')!({})).resolves.toMatchObject({
      exists: true, valid: false, approved: false, error: expect.stringMatching(/unsupported transport/),
    })
    await expect(mocks.handlers.get('repoMcp:approve')!({})).resolves.toMatchObject({
      error: expect.stringMatching(/unsupported transport/),
    })
    expect(fs.existsSync(storedApprovals)).toBe(false)
  })
})
