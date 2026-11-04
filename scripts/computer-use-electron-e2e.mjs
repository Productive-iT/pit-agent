import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electronPath = createRequire(import.meta.url)('electron')
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-computer-use-'))
const userData = path.join(root, 'user-data')
await fs.mkdir(userData, { recursive: true })
// CI enables auto-approval for the broad smoke suite; this E2E must create the
// real approval dialogs so deny/approve and the emergency-stop path are tested.
const { VD_AGENT_AUTO_APPROVE_TOOLS: _autoApprove, ...baseEnv } = process.env
const env = { ...baseEnv, VD_AGENT_DISABLE_ENV_IMPORT: '1', VD_AGENT_COMPUTER_USE_TEST_MODE: '1' }
const app = await electron.launch({ executablePath: electronPath, args: [repo, `--user-data-dir=${userData}`], cwd: repo, env })
const page = await app.firstWindow()
try {
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(async () => { const settings = await window.api.loadSettings(); await window.api.saveSettings({ ...settings, computerUseEnabled: true, computerUseScreenshotAlwaysAllow: true, permissionMode: 'ask-risky' }) })
  const workspace = root
  const screenshot = await page.evaluate((workspace) => window.api.toolExecute({ name: 'computer_screenshot', args: {}, workspace }), workspace)
  const screenshotPayload = JSON.parse(String(screenshot.result || '{}'))
  assert.ok((screenshotPayload.imageData || screenshotPayload.imagePath || '').length > 0, 'computer screenshot was empty')
  const denied = page.evaluate((workspace) => window.api.toolExecute({ name: 'computer_click', args: { x: 10, y: 20, windowTitle: 'Dummy test window' }, workspace }), workspace)
  await page.waitForTimeout(400)
  const denyWindow = (await app.windows()).at(-1)
  assert.ok(denyWindow, 'approval dialog did not open for click')
  await denyWindow.close()
  const deniedResult = await denied
  assert.match(String(deniedResult.error || ''), /declined|User declined/i)
  const allowed = page.evaluate((workspace) => window.api.toolExecute({ name: 'computer_type', args: { text: 'dummy text', windowTitle: 'Dummy test window' }, workspace }), workspace)
  await page.waitForTimeout(400)
  const approval = (await app.windows()).at(-1)
  assert.ok(approval, 'approval dialog did not open for type')
  await approval.getByText('Approve', { exact: true }).click()
  assert.equal((await allowed).result, 'Computer action completed.')
  await page.evaluate(() => window.api.computerUseStop())
  const stopped = await page.evaluate((workspace) => window.api.toolExecute({ name: 'computer_key', args: { key: 'ENTER', windowTitle: 'Dummy test window' }, workspace }), workspace)
  assert.match(String(stopped.error || ''), /stopped|disabled/i)
  await page.evaluate(async () => { const settings = await window.api.loadSettings(); await window.api.saveSettings({ ...settings, computerUseEnabled: true }) })
  const reenabled = await page.evaluate((workspace) => window.api.toolExecute({ name: 'computer_screenshot', args: {}, workspace }), workspace)
  assert.ok(String(reenabled.result || '').length > 0, 'computer use did not recover after re-enable')
  await page.screenshot({ path: path.join(repo, '.work', 'after', 'computer-use', 'approval-and-stop.png') })
  console.log(JSON.stringify({ status: 'pass', denied: true, approved: true, emergencyStop: true, realAppsTouched: false }))
} finally {
  await app.close().catch(() => {})
  await fs.rm(root, { recursive: true, force: true })
}
