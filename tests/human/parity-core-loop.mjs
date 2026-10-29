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

async function launchFixture({ settings, responses, workspace }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-parity-core-'))
  const userData = path.join(root, 'userdata')
  await fs.mkdir(userData, { recursive: true })
  let calls = 0
  const server = http.createServer(async (request, response) => {
    if (request.url?.endsWith('/models')) {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'parity-core-model' }] }))
      return
    }
    if (!request.url?.endsWith('/chat/completions')) { response.writeHead(404).end(); return }
    let raw = ''
    for await (const chunk of request) raw += chunk
    const payload = JSON.parse(raw)
    const transcript = JSON.stringify(payload.messages || [])
    const content = responses({ transcript, calls })
    calls += 1
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({
    providers: [{ id: 'custom_openai', name: 'Core loop fixture', apiKey: 'test-only', baseUrl, model: 'parity-core-model', models: ['parity-core-model'], hasKey: true }],
    activeProvider: 'custom_openai', workspacePath: workspace, teamMode: 'off', setupChecklistDismissed: true,
    ...settings,
  }, null, 2))
  const app = await playwright._electron.launch({
    executablePath: electron,
    args: [repo, `--user-data-dir=${userData}`],
    cwd: repo,
    env: { ...process.env, VD_AGENT_DISABLE_ENV_IMPORT: '1', VD_AGENT_AUTO_APPROVE_TOOLS: '1' },
  })
  return { app, userData, root, server, baseUrl, calls: () => calls }
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-parity-core-fixtures-'))
const hunkWorkspace = path.join(root, 'hunks')
const verifyWorkspace = path.join(root, 'verify')
await fs.mkdir(hunkWorkspace, { recursive: true })
await fs.mkdir(verifyWorkspace, { recursive: true })
await fs.writeFile(path.join(hunkWorkspace, 'first.ts'), 'const first = 1\n')
await fs.writeFile(path.join(hunkWorkspace, 'second.ts'), 'const second = 1\n')
await fs.writeFile(path.join(verifyWorkspace, 'package.json'), JSON.stringify({
  scripts: {
    lint: 'node -e "const fs=require(\'fs\');if(!fs.existsSync(\'fix.flag\'))process.exit(1)"',
    test: 'node -e "process.exit(0)"',
  },
}, null, 2))

let hunkRun
try {
  const firstPath = path.join(hunkWorkspace, 'first.ts')
  const secondPath = path.join(hunkWorkspace, 'second.ts')
  hunkRun = await launchFixture({
    workspace: hunkWorkspace,
    settings: { permissionMode: 'auto', hunkReviewEnabled: true },
    responses: ({ transcript }) => transcript.includes('Tool results:')
      ? 'Accepted patch hunks are complete.'
      : `\`\`\`tool\n${JSON.stringify({ name: 'multi_file_edit', args: { edits: [
        { path: firstPath, old_string: '1', new_string: '2' },
        { path: secondPath, old_string: '1', new_string: '3' },
      ] } })}\n\`\`\``,
  })
  const page = await hunkRun.app.firstWindow()
  const input = page.getByRole('textbox', { name: 'Chat message input' })
  await input.waitFor({ state: 'visible', timeout: 20_000 })
  const approvalPromise = hunkRun.app.waitForEvent('window')
  await input.fill('Apply the two fixture changes.')
  await input.press('Enter')
  const approval = await approvalPromise
  await approval.waitForLoadState('domcontentloaded')
  await approval.locator('input[data-hunk="hunk-2"]').uncheck()
  await approval.getByRole('link', { name: 'Approve selected' }).click()
  await page.getByText('Accepted patch hunks are complete.', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
  const first = await fs.readFile(firstPath, 'utf8')
  const second = await fs.readFile(secondPath, 'utf8')
  if (!first.includes('= 2') || !second.includes('= 1')) throw new Error('Per-hunk acceptance wrote the wrong files')
  await hunkRun.app.close()
  await new Promise((resolve) => hunkRun.server.close(resolve))
  hunkRun = undefined

  let verifyRun
  try {
    let repairSent = false
    verifyRun = await launchFixture({
      workspace: verifyWorkspace,
      settings: { permissionMode: 'auto', autoVerifyFix: true, hunkReviewEnabled: false },
      responses: ({ transcript }) => {
        if (transcript.includes('Automatic verification attempt') && !repairSent) {
          repairSent = true
          return `\`\`\`tool\n${JSON.stringify({ name: 'write_file', args: { path: path.join(verifyWorkspace, 'fix.flag'), content: 'fixed\n' } })}\n\`\`\``
        }
        if (transcript.includes('Tool results:')) return 'Repair complete.'
        return `\`\`\`tool\n${JSON.stringify({ name: 'write_file', args: { path: path.join(verifyWorkspace, 'changed.txt'), content: 'changed\n' } })}\n\`\`\``
      },
    })
    const verifyPage = await verifyRun.app.firstWindow()
    const verifyInput = verifyPage.getByRole('textbox', { name: 'Chat message input' })
    await verifyInput.waitFor({ state: 'visible', timeout: 20_000 })
    await verifyInput.fill('Make the fixture change and verify it.')
    await verifyInput.press('Enter')
    try {
      await verifyPage.getByText('Repair complete.', { exact: true }).waitFor({ state: 'visible', timeout: 60_000 })
    } catch (error) {
      console.error(`VERIFY_DEBUG calls=${verifyRun.calls()}\n${await verifyPage.locator('body').innerText()}`)
      throw error
    }
    await verifyPage.getByRole('tab', { name: 'Tasks' }).click()
    await verifyPage.getByText(/Verification passed after 2 attempts/).waitFor({ state: 'visible', timeout: 20_000 })
    if (!(await fs.stat(path.join(verifyWorkspace, 'fix.flag')).then(() => true).catch(() => false))) throw new Error('Repair loop did not apply the fix')
    await verifyRun.app.close()
    await new Promise((resolve) => verifyRun.server.close(resolve))
    verifyRun = undefined
  } finally {
    if (verifyRun) {
      await verifyRun.app.close().catch(() => {})
      await new Promise((resolve) => verifyRun.server.close(resolve))
    }
  }
  console.log(JSON.stringify({ status: 'pass', checks: ['per-hunk accept/reject', 'stale-safe patch path covered by unit tests', 'bounded verification repair loop'] }))
} finally {
  if (hunkRun) await hunkRun.app.close().catch(() => {})
  if (hunkRun) await new Promise((resolve) => hunkRun.server.close(resolve))
  await fs.rm(root, { recursive: true, force: true })
}
