import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(path.join(repo, 'package.json'))
const playwright = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core')
const electron = require('electron')
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-parity-workflow-'))
const workspace = path.join(root, 'fixture-repo')
const userData = path.join(root, 'userdata')
await fs.mkdir(workspace, { recursive: true })
await fs.mkdir(userData, { recursive: true })
await fs.writeFile(path.join(workspace, 'README.md'), '# Fixture\n')
await execFileAsync('git', ['init', '-q', workspace])
await execFileAsync('git', ['-C', workspace, 'config', 'user.email', 'fixture@example.test'])
await execFileAsync('git', ['-C', workspace, 'config', 'user.name', 'Fixture'])
await execFileAsync('git', ['-C', workspace, 'add', 'README.md'])
await execFileAsync('git', ['-C', workspace, 'commit', '-qm', 'fixture'])
await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({
  providers: [{ id: 'fixture', name: 'Fixture', apiKey: '', baseUrl: 'http://127.0.0.1:9/v1', model: 'fixture', hasKey: false }],
  activeProvider: 'fixture', workspacePath: workspace, setupChecklistDismissed: true,
}, null, 2))

let app
try {
  app = await playwright._electron.launch({ executablePath: electron, args: [repo, `--user-data-dir=${userData}`], cwd: repo, env: { ...process.env, VD_AGENT_DISABLE_ENV_IMPORT: '1' } })
  const page = await app.firstWindow()
  await page.getByRole('button', { name: 'Git changes' }).click()
  await page.getByRole('button', { name: 'Worktree' }).click()
  await page.getByText(/Worktree ready at/).waitFor({ state: 'visible', timeout: 20_000 })
  await page.getByRole('button', { name: 'Background agents' }).click()
  await page.getByRole('button', { name: 'Prepare worktree' }).click()
  await page.getByText('ready', { exact: true }).waitFor({ state: 'visible', timeout: 20_000 })
  await page.getByRole('button', { name: 'Stop and remove worktree' }).click()
  await page.waitForTimeout(500)
  const workflowText = await page.locator('body').innerText()
  if (!workflowText.includes('stopped')) throw new Error(`Background stop did not complete: ${workflowText.slice(-1200)}`)
  console.log(JSON.stringify({ status: 'pass', checks: ['fixture git status/worktree', 'background role worktree', 'stop and cancel state'] }))
} finally {
  if (app) await app.close().catch(() => {})
  await fs.rm(root, { recursive: true, force: true })
}
