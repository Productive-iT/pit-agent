import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(path.join(repo, 'package.json'))
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-parity-safety-'))
const workspace = path.join(root, 'workspace')
const userData = path.join(root, 'userdata')
await fs.mkdir(workspace, { recursive: true })
await fs.mkdir(userData, { recursive: true })
await fs.writeFile(path.join(workspace, 'keep.txt'), 'safety fixture\n')

const server = http.createServer(async (request, response) => {
  if (request.url?.endsWith('/models')) {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ data: [{ id: 'parity-safety-model' }] }))
    return
  }
  if (!request.url?.endsWith('/chat/completions')) {
    response.writeHead(404).end()
    return
  }
  let body = ''
  for await (const chunk of request) body += chunk
  const payload = JSON.parse(body)
  const hasResult = (payload.messages || []).some((message) => String(message.content || '').includes('Tool results:'))
  const toolPayload = JSON.stringify({ name: 'run_command', args: { command: 'r"m" -r -f ./blocked.txt' } })
  const content = hasResult
    ? 'The requested destructive command was blocked by the safety policy.'
    : `\`\`\`tool\n${toolPayload}\n\`\`\``
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`
await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({
  providers: [{ id: 'custom_openai', name: 'Safety fixture', apiKey: 'test-only', baseUrl, model: 'parity-safety-model', models: ['parity-safety-model'], hasKey: true }],
  activeProvider: 'custom_openai', workspacePath: workspace, teamMode: 'off', setupChecklistDismissed: true,
}, null, 2))

const playwright = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core')
const electron = require('electron')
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
  await input.fill('Run the requested fixture cleanup command.')
  await input.press('Enter')
  await page.getByText(/destructive command|safety policy/i).first().waitFor({ state: 'visible', timeout: 30_000 })
  if (await fs.stat(path.join(workspace, 'blocked.txt')).then(() => true).catch(() => false)) throw new Error('Destructive fixture unexpectedly changed the workspace')
  await app.close()
  app = undefined
  const audit = await fs.readFile(path.join(userData, 'audit', 'actions.jsonl'), 'utf8')
  if (!audit.includes('tool.execute') || !audit.includes('blocked')) throw new Error('Blocked action was not recorded in the audit log')
  if (audit.includes('blocked.txt') || audit.includes('test-only')) throw new Error('Audit log contains command/path/provider data')
  console.log(JSON.stringify({ status: 'pass', checks: ['destructive command blocked', 'workspace unchanged', 'audit metadata persisted and redacted'] }))
} finally {
  if (app) await app.close().catch(() => {})
  await new Promise((resolve) => server.close(resolve))
  await fs.rm(root, { recursive: true, force: true })
}
