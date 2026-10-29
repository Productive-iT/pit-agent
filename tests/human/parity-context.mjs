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
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-parity-context-'))
const workspace = path.join(root, 'workspace')
const userData = path.join(root, 'userdata')
await fs.mkdir(path.join(workspace, 'docs'), { recursive: true })
await fs.mkdir(path.join(workspace, 'src'), { recursive: true })
await fs.writeFile(path.join(workspace, 'AGENTS.md'), 'Use fixture instructions and always run focused checks.\nAPI_KEY=hidden-fixture-value')
await fs.writeFile(path.join(workspace, 'docs', 'guide.md'), '# Fixture guide\n')
await fs.writeFile(path.join(workspace, 'src', 'needle.ts'), 'export const needle = true\n')
await fs.writeFile(path.join(workspace, 'package.json'), JSON.stringify({ name: 'parity-context-fixture', scripts: { test: 'node -e "process.exit(0)"' } }))
await fs.writeFile(path.join(workspace, 'README.md'), '# Context fixture\n')
await fs.mkdir(userData, { recursive: true })

let seenSystemPrompt = ''
let searchCalls = 0
const server = http.createServer(async (request, response) => {
  if (request.url?.endsWith('/models')) {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ data: [{ id: 'parity-context-model' }] }))
    return
  }
  if (!request.url?.endsWith('/chat/completions')) { response.writeHead(404).end(); return }
  let raw = ''
  for await (const chunk of request) raw += chunk
  const payload = JSON.parse(raw)
  seenSystemPrompt = String(payload.messages?.find((message) => message.role === 'system')?.content || '')
  const hasToolResult = (payload.messages || []).some((message) => String(message.content || '').includes('Tool results:'))
  const content = hasToolResult
    ? 'The local index found src/needle.ts.'
    : `\`\`\`tool\n${JSON.stringify({ name: 'repo_search', args: { query: 'needle', limit: 5 } })}\n\`\`\``
  if (!hasToolResult) searchCalls += 1
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }))
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`
await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({
  providers: [{ id: 'custom_openai', name: 'Context fixture', apiKey: 'test-only', baseUrl, model: 'parity-context-model', models: ['parity-context-model'], hasKey: true }],
  activeProvider: 'custom_openai', workspacePath: workspace, teamMode: 'off', setupChecklistDismissed: true, workspaceRulesEnabled: true,
}, null, 2))

let app
try {
  app = await playwright._electron.launch({
    executablePath: electron,
    args: [repo, `--user-data-dir=${userData}`],
    cwd: repo,
    env: { ...process.env, VD_AGENT_DISABLE_ENV_IMPORT: '1', VD_AGENT_AUTO_APPROVE_TOOLS: '1' },
  })
  const page = await app.firstWindow()
  const input = page.getByRole('textbox', { name: 'Chat message input' })
  await input.waitFor({ state: 'visible', timeout: 20_000 })
  await page.getByText(/tokens \(estimate\)/).waitFor({ state: 'visible', timeout: 20_000 })

  await input.fill('@AG')
  await page.getByRole('menuitem').filter({ hasText: 'AGENTS.md' }).waitFor({ state: 'visible', timeout: 20_000 })
  await input.press('Enter')
  await page.getByText('AGENTS.md').first().waitFor({ state: 'visible', timeout: 20_000 })

  await input.fill('Search the local fixture index.')
  await input.press('Enter')
  await page.getByText('The local index found src/needle.ts.', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
  if (searchCalls !== 1) throw new Error(`Expected one local repo search, got ${searchCalls}`)
  if (!seenSystemPrompt.includes('Use fixture instructions')) throw new Error('AGENTS.md was not injected into the system prompt')
  if (seenSystemPrompt.includes('hidden-fixture-value')) throw new Error('Rule loader leaked a key-shaped value')

  await page.keyboard.press('Control+,')
  await page.getByText(/View local project memory/).waitFor({ state: 'visible', timeout: 20_000 })
  await page.getByText(/View workspace rules \(AGENTS\.md\)/).waitFor({ state: 'visible', timeout: 20_000 })
  console.log(JSON.stringify({ status: 'pass', checks: ['context meter', '@ mention for AGENTS.md', 'local indexed search', 'workspace rules injection', 'project memory visibility'] }))
} finally {
  if (app) await app.close().catch(() => {})
  await new Promise((resolve) => server.close(resolve))
  await fs.rm(root, { recursive: true, force: true })
}
