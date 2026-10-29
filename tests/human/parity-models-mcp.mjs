import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(path.join(repo, 'package.json'))
const playwright = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core')
const electron = require('electron')
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-parity-models-'))
const workspace = path.join(root, 'workspace')
const userData = path.join(root, 'userdata')
await fs.mkdir(workspace, { recursive: true })
await fs.writeFile(path.join(workspace, 'fixture.ts'), 'export const fixture = true\n')
await fs.mkdir(userData, { recursive: true })

let modelCalls = 0
let mcpCalls = 0
const model = http.createServer(async (request, response) => {
  if (request.url?.endsWith('/models')) {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ data: [{ id: 'fixture-model' }] }))
    return
  }
  let raw = ''
  for await (const chunk of request) raw += String(chunk)
  const payload = JSON.parse(raw)
  modelCalls += 1
  const hasList = (payload.messages || []).some((message) => String(message.content || '').includes('fixture_echo'))
  const hasCall = (payload.messages || []).some((message) => String(message.content || '').includes('mcp-result'))
  const content = hasCall
    ? 'MCP fixture answered.'
    : hasList
      ? '```tool\n{"name":"mcp_call_tool","args":{"serverId":"fixture","toolName":"fixture_echo","arguments":{"value":"ok"}}}\n```'
      : '```tool\n{"name":"mcp_list_tools","args":{"serverId":"fixture"}}\n```'
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }))
})
const mcp = http.createServer(async (request, response) => {
  let raw = ''
  for await (const chunk of request) raw += String(chunk)
  const payload = JSON.parse(raw)
  if (payload.method === 'tools/list') {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: { tools: [{ name: 'fixture_echo', description: 'Fixture echo' }] } }))
  } else {
    mcpCalls += 1
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: { content: [{ type: 'text', text: 'mcp-result:ok' }] } }))
  }
})
await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve))
await new Promise((resolve) => mcp.listen(0, '127.0.0.1', resolve))
const modelBase = `http://127.0.0.1:${model.address().port}/v1`
const mcpUrl = `http://127.0.0.1:${mcp.address().port}/mcp`
await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({
  providers: [{ id: 'custom_openai', name: 'Fixture', apiKey: 'fixture-only', baseUrl: modelBase, model: 'fixture-model', models: ['fixture-model'], hasKey: true }],
  activeProvider: 'custom_openai', workspacePath: workspace, teamMode: 'off', setupChecklistDismissed: true,
  mcp: { enabled: true, servers: [{ id: 'fixture', name: 'Fixture MCP', transport: 'http', url: mcpUrl, timeoutMs: 5000 }] },
}, null, 2))

let app
try {
  app = await playwright._electron.launch({ executablePath: electron, args: [repo, `--user-data-dir=${userData}`], cwd: repo, env: { ...process.env, VD_AGENT_DISABLE_ENV_IMPORT: '1', VD_AGENT_AUTO_APPROVE_TOOLS: '1' } })
  const page = await app.firstWindow()
  const input = page.getByRole('textbox', { name: 'Chat message input' })
  await input.waitFor({ state: 'visible', timeout: 20_000 })
  await page.getByTitle('Choose a model budget and model').click()
  await page.getByRole('tab', { name: 'Efficient' }).waitFor({ state: 'visible', timeout: 20_000 })
  await input.fill('Use the configured fixture MCP server.')
  await input.press('Enter')
  await page.getByText('MCP fixture answered.', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
  if (modelCalls < 3) throw new Error(`Expected model tool loop, got ${modelCalls} model calls`)
  if (mcpCalls !== 1) throw new Error(`Expected one MCP tool call, got ${mcpCalls}`)
  console.log(JSON.stringify({ status: 'pass', checks: ['per-chat model controls visible', 'HTTP MCP discovery', 'MCP call through IPC', 'fixture-only approval override', 'final answer'] }))
} finally {
  if (app) await app.close().catch(() => {})
  await new Promise((resolve) => model.close(resolve))
  await new Promise((resolve) => mcp.close(resolve))
  await fs.rm(root, { recursive: true, force: true })
}
