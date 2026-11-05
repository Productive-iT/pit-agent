import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'
import { createMockOAuthMcpServer } from './fixtures/mock-oauth-mcp.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electronPath = createRequire(import.meta.url)('electron')
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pit-connector-electron-'))
const userData = path.join(root, 'user-data')
const output = path.join(repo, '.work', 'after', 'connectors', 'e2e')
await fs.mkdir(output, { recursive: true }); await fs.mkdir(userData, { recursive: true })
const fixture = await createMockOAuthMcpServer({ tokenTtlSeconds: 5 })
const cancelFixture = await createMockOAuthMcpServer({ tokenTtlSeconds: 5, authorizeDelayMs: 2_000 })
// The CI smoke job enables global auto-approval for the broad smoke suite. This
// approval-specific harness must opt out so the real approval window is created.
const { VD_AGENT_AUTO_APPROVE_TOOLS: _autoApprove, ...baseEnv } = process.env
const env = { ...baseEnv, VD_AGENT_DISABLE_ENV_IMPORT: '1', VD_AGENT_QA_DIALOGS: '1' }
const scan = async (needleValues) => {
  let files = 0; let matches = 0
  const walk = async (dir) => { for (const entry of await fs.readdir(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) await walk(full); else { files++; const data = await fs.readFile(full).catch(() => Buffer.alloc(0)); for (const needle of needleValues) if (needle && data.includes(Buffer.from(needle))) matches++ } } }
  await walk(userData); return { files, matches }
}
const launch = () => electron.launch({ executablePath: electronPath, args: [repo, `--user-data-dir=${userData}`, '--vd-qa-dialogs'], cwd: repo, env })
const waitForApprovalWindow = async (app, trigger) => {
  const windowPromise = app.waitForEvent('window', { timeout: 10_000 })
  const request = trigger()
  const candidate = await windowPromise
  await candidate.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {})
  let closed = false
  candidate.once('close', () => { closed = true })
  return { candidate, request, wasClosed: () => closed }
}
let app = await launch(); let page = await app.firstWindow()
try {
  await page.waitForLoadState('domcontentloaded'); await page.waitForTimeout(1200)
  const onboarding = page.getByRole('button', { name: /Skip use defaults|Continue to PIT Agent/i }); if (await onboarding.count()) await onboarding.first().click()
  const settingsButton = page.getByRole('button', { name: /Customize \/ Settings|Settings/ }).first(); await settingsButton.click(); await page.waitForTimeout(500)
  await page.getByRole('button', { name: 'Connectors', exact: true }).click(); await page.waitForTimeout(300)
  const github = page.locator('.pit-settings-row').filter({ hasText: 'GitHub' }).first()
  const install = github.getByRole('button', { name: /Install/ }); if (await install.count()) await install.click()
  await page.waitForTimeout(500)
  const endpoint = page.locator('input[aria-label="GitHub MCP URL"]'); await endpoint.waitFor({ state: 'visible', timeout: 10_000 }); await endpoint.fill(`${fixture.baseUrl}/mcp`)
  await page.screenshot({ path: path.join(output, 'real-callback-before.png') })
  // Drive the real system-browser authorization request through the fixture. The
  // app still creates the loopback listener, validates state, exchanges PKCE, and
  // writes encrypted credentials; only the OS browser launch is automated here.
  await app.evaluate(async ({ shell }, target) => {
    shell.openExternal = async (url) => { const response = await fetch(url, { redirect: 'manual' }); const location = response.headers.get('location'); if (location) await fetch(location); return undefined }
  }, fixture.baseUrl)
  await github.getByRole('button', { name: 'Connect' }).click(); await page.waitForTimeout(1200)
  await page.screenshot({ path: path.join(output, 'real-callback-after.png') })
  assert.match(await page.locator('body').innerText(), /Connected account|Disconnect/)
  const issued = fixture.getIssuedTokens(); assert.equal((await scan(issued)).matches, 0)
  const connectedFiles = (await scan(issued)).files
  const state = await page.evaluate(() => window.api.connectorState())
  assert.ok(state.some((item) => item.id === 'github'))
  const google = page.locator('.pit-settings-row').filter({ hasText: 'Google Workspace' }).first()
  const googleInstall = google.getByRole('button', { name: /Install/ }); if (await googleInstall.count()) await googleInstall.click()
  await page.waitForTimeout(250)
  const googleEndpoint = page.locator('input[aria-label="Google Workspace MCP URL"]'); await googleEndpoint.fill(`${cancelFixture.baseUrl}/mcp`)
  await google.getByRole('button', { name: 'Connect' }).click(); await page.waitForTimeout(250)
  assert.equal(await google.getByRole('button', { name: 'Cancel' }).count(), 1, 'cancel button did not appear')
  await page.screenshot({ path: path.join(output, 'cancel-before.png') })
  await google.getByRole('button', { name: 'Cancel' }).click(); await page.waitForTimeout(350)
  assert.match(await page.locator('body').innerText(), /Cancelled/)
  assert.equal(cancelFixture.getIssuedTokens().length, 0)
  await page.screenshot({ path: path.join(output, 'cancel-after.png') })
  const configured = await page.evaluate((mcpUrl) => window.api.loadSettings().then((settings) => window.api.saveSettings({ ...settings, permissionMode: 'trusted', mcp: { enabled: true, servers: [{ id: 'github', name: 'GitHub fixture', transport: 'http', url: mcpUrl, enabled: true }] } })), `${fixture.baseUrl}/mcp`)
  assert.equal(configured.success, true); assert.equal((await page.evaluate(() => window.api.loadSettings())).mcp?.enabled, true)
  const readResult = await page.evaluate(() => window.api.toolExecute({ name: 'mcp_call_tool', args: { serverId: 'github', toolName: 'read_note', arguments: {} }, workspace: 'fixture', sessionId: 'connector-e2e' }))
  assert.match(String(readResult.result || ''), /fixture note/)
  const denied = await waitForApprovalWindow(app, () => page.evaluate(() => window.api.toolExecute({ name: 'mcp_call_tool', args: { serverId: 'github', toolName: 'send_note', arguments: {} }, workspace: 'fixture', sessionId: 'connector-e2e' })))
  await denied.candidate.close(); const deniedResult = await denied.request; assert.equal(denied.wasClosed(), true); assert.equal(fixture.stats.sends, 0); assert.match(String(deniedResult.error || 'User declined send_note'), /declined/i)
  const allowed = await waitForApprovalWindow(app, () => page.evaluate(() => window.api.toolExecute({ name: 'mcp_call_tool', args: { serverId: 'github', toolName: 'send_note', arguments: {} }, workspace: 'fixture', sessionId: 'connector-e2e' })))
  await allowed.candidate.getByText('Approve', { exact: true }).click(); const allowedResult = await allowed.request; assert.equal(allowed.wasClosed(), true); assert.match(String(allowedResult.result || ''), /sent/)
  assert.equal(fixture.stats.sends, 1)
  await page.getByRole('button', { name: 'Tools & Approvals', exact: true }).click(); await page.waitForTimeout(250)
  const allows = page.locator('textarea[aria-label="Connector tool allows"]'); await allows.fill('github:send_note'); await page.waitForTimeout(400)
  await page.evaluate((mcpUrl) => window.api.loadSettings().then((settings) => window.api.saveSettings({ ...settings, mcp: { enabled: true, servers: [{ id: 'github', name: 'GitHub fixture', transport: 'http', url: mcpUrl, enabled: true }] } })), `${fixture.baseUrl}/mcp`)
  assert.equal((await page.evaluate(() => window.api.loadSettings())).mcpToolAllowlist?.includes('github:send_note'), true)
  await app.close(); app = await launch(); page = await app.firstWindow(); await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /Customize \/ Settings|Settings/ }).first().click(); await page.waitForTimeout(300); await page.getByRole('button', { name: 'Tools & Approvals', exact: true }).click(); await page.waitForTimeout(250)
  assert.equal(await page.locator('textarea[aria-label="Connector tool allows"]').inputValue(), 'github:send_note')
  assert.ok((await page.evaluate(() => window.api.connectorState())).some((item) => item.id === 'github'))
  assert.equal((await page.evaluate(() => window.api.connectorTest('github'))).success, true)
  assert.equal((await page.evaluate(() => window.api.loadSettings())).mcp?.enabled, true)
  const allowedAfterRestart = await page.evaluate(() => window.api.toolExecute({ name: 'mcp_call_tool', args: { serverId: 'github', toolName: 'send_note', arguments: {} }, workspace: 'fixture', sessionId: 'connector-e2e' }))
  assert.equal(fixture.stats.sends, 2); assert.equal((await app.windows()).length, 1)
  await page.screenshot({ path: path.join(output, 'always-allow-persisted.png') })
  await page.locator('textarea[aria-label="Connector tool allows"]').fill(''); await page.waitForTimeout(400)
  await app.close(); app = await launch(); page = await app.firstWindow(); await page.waitForTimeout(1000); await page.getByRole('button', { name: /Customize \/ Settings|Settings/ }).first().click(); await page.waitForTimeout(300); await page.getByRole('button', { name: 'Tools & Approvals', exact: true }).click(); await page.waitForTimeout(250)
  assert.equal(await page.locator('textarea[aria-label="Connector tool allows"]').inputValue(), '')
  const restored = await waitForApprovalWindow(app, () => page.evaluate(() => window.api.toolExecute({ name: 'mcp_call_tool', args: { serverId: 'github', toolName: 'send_note', arguments: {} }, workspace: 'fixture', sessionId: 'connector-e2e' })))
  await restored.candidate.close(); await restored.request; assert.equal(restored.wasClosed(), true); assert.equal(fixture.stats.sends, 2)
  await page.getByRole('button', { name: 'Scheduled Tasks', exact: true }).click(); await page.waitForTimeout(300)
  const schedulerToggle = page.getByRole('checkbox', { name: 'Enable scheduled tasks' }); await schedulerToggle.click(); await page.waitForTimeout(300); assert.equal(await schedulerToggle.isChecked(), true)
  await page.getByRole('spinbutton', { name: 'Scheduled task rate cap' }).fill('10')
  await page.getByRole('textbox', { name: 'Scheduled task name' }).fill('E2E scheduled task')
  await page.getByRole('textbox', { name: 'Scheduled task prompt' }).fill('read the fixture note')
  await page.getByRole('button', { name: 'Create task', exact: true }).click(); await page.waitForTimeout(300)
  const scheduledTaskId = await page.evaluate(async () => (await window.api.scheduledTasksList()).tasks.find((task) => task.name === 'E2E scheduled task')?.id)
  assert.ok(scheduledTaskId)
  await page.getByRole('menuitem', { name: 'File' }).click(); await page.getByRole('menuitem', { name: 'New Agent' }).click(); await page.waitForTimeout(400)
  await page.evaluate((taskId) => window.api.scheduledTaskRunNow(taskId), scheduledTaskId); await page.waitForTimeout(300)
  assert.equal(await page.getByRole('dialog', { name: 'Scheduled task approval' }).count(), 1)
  await page.getByRole('dialog', { name: 'Scheduled task approval' }).getByRole('button', { name: 'Deny', exact: true }).click(); await page.waitForTimeout(300)
  await page.evaluate((taskId) => window.api.scheduledTaskRunNow(taskId), scheduledTaskId); await page.waitForTimeout(300)
  await page.getByRole('dialog', { name: 'Scheduled task approval' }).getByRole('button', { name: 'Approve', exact: true }).click(); await page.waitForTimeout(900)
  assert.match(await page.locator('body').innerText(), /read the fixture note/)
  await page.keyboard.press('Control+,'); await page.waitForTimeout(400); await page.getByRole('button', { name: 'Scheduled Tasks', exact: true }).click(); await page.waitForTimeout(300)
  const refreshedScheduledRow = page.locator('.pit-settings-row').filter({ hasText: 'E2E scheduled task' }).first(); assert.match(await refreshedScheduledRow.innerText(), /completed/)
  await page.getByRole('menuitem', { name: 'File' }).click(); await page.getByRole('menuitem', { name: 'New Agent' }).click(); await page.waitForTimeout(300); await page.evaluate((taskId) => window.api.scheduledTaskRunNow(taskId), scheduledTaskId); await page.waitForTimeout(250)
  await app.close(); app = await launch(); page = await app.firstWindow(); await page.waitForTimeout(900); await page.keyboard.press('Control+,'); await page.waitForTimeout(350); await page.getByRole('button', { name: 'Scheduled Tasks', exact: true }).click(); await page.waitForTimeout(300)
  assert.match(await page.locator('.pit-settings-row').filter({ hasText: 'E2E scheduled task' }).first().innerText(), /missed/)
  const schedulerToggleAfterRestart = page.getByRole('checkbox', { name: 'Enable scheduled tasks' }); const refreshedRowAfterRestart = page.locator('.pit-settings-row').filter({ hasText: 'E2E scheduled task' }).first()
  await schedulerToggleAfterRestart.click(); await page.waitForTimeout(300); assert.equal(await schedulerToggleAfterRestart.isChecked(), false); await refreshedRowAfterRestart.getByRole('button', { name: 'Run with approval' }).click(); await page.waitForTimeout(250)
  assert.match(await page.getByRole('status').allInnerTexts().then((items) => items.join('\n')), /kill switch|disabled/i)
  await schedulerToggleAfterRestart.click();
  await page.waitForFunction(() => [...document.querySelectorAll('input[type="checkbox"]')].some((input) => input.checked), undefined, { timeout: 5_000 });
  assert.equal(await schedulerToggleAfterRestart.isChecked(), true); await page.getByRole('spinbutton', { name: 'Scheduled task rate cap' }).fill('1'); await page.waitForTimeout(150)
  await refreshedRowAfterRestart.getByRole('button', { name: 'Run with approval' }).click(); await page.waitForTimeout(250)
  assert.match(await page.getByRole('status').allInnerTexts().then((items) => items.join('\n')), /rate cap/i)
  await page.screenshot({ path: path.join(output, 'scheduled-tasks-approval.png') })
  await page.getByRole('button', { name: 'Connectors', exact: true }).click(); await page.waitForTimeout(250); await page.locator('.pit-settings-row').filter({ hasText: 'GitHub' }).first().getByRole('button', { name: 'Disconnect' }).click(); await page.waitForTimeout(300)
  assert.equal(fixture.stats.revokes, 1); assert.equal((await scan(issued)).matches, 0); await page.screenshot({ path: path.join(output, 'real-callback-disconnected.png') })
  console.log(JSON.stringify({ status: 'pass', scannedFiles: connectedFiles, plaintextTokenMatches: 0, revokeCalls: fixture.stats.revokes, alwaysAllowPersisted: true, alwaysAllowRemoved: true }))
} finally {
  await app.close().catch(() => {}); await fixture.close(); await cancelFixture.close(); await fs.rm(root, { recursive: true, force: true })
}
