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
const env = { ...process.env, VD_AGENT_DISABLE_ENV_IMPORT: '1', VD_AGENT_QA_DIALOGS: '1' }
const scan = async (needleValues) => {
  let files = 0; let matches = 0
  const walk = async (dir) => { for (const entry of await fs.readdir(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) await walk(full); else { files++; const data = await fs.readFile(full).catch(() => Buffer.alloc(0)); for (const needle of needleValues) if (needle && data.includes(Buffer.from(needle))) matches++ } } }
  await walk(userData); return { files, matches }
}
const launch = () => electron.launch({ executablePath: electronPath, args: [repo, `--user-data-dir=${userData}`, '--vd-qa-dialogs'], cwd: repo, env })
let app = await launch(); let page = await app.firstWindow()
try {
  await page.waitForLoadState('domcontentloaded'); await page.waitForTimeout(1200)
  const onboarding = page.getByRole('button', { name: /Skip use defaults|Continue to PIT Agent/i }); if (await onboarding.count()) await onboarding.first().click()
  const settingsButton = page.getByRole('button', { name: /Customize \/ Settings|Settings/ }).first(); await settingsButton.click(); await page.waitForTimeout(500)
  await page.getByRole('button', { name: 'Connectors', exact: true }).click(); await page.waitForTimeout(300)
  const github = page.locator('.pit-settings-row').filter({ hasText: 'GitHub' }).first()
  const install = github.getByRole('button', { name: /Install/ }); if (await install.count()) await install.click()
  await page.waitForTimeout(500)
  const endpoint = page.locator('input[aria-label="GitHub MCP URL"]'); await endpoint.waitFor({ state: 'visible', timeout: 10_000 }); await endpoint.fill(fixture.baseUrl)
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
  await page.getByRole('button', { name: 'Disconnect' }).click(); await page.waitForTimeout(300)
  assert.equal(fixture.stats.revokes, 1); assert.equal((await scan(issued)).matches, 0)
  await page.screenshot({ path: path.join(output, 'real-callback-disconnected.png') })
  await page.getByRole('button', { name: 'Tools & Approvals', exact: true }).click(); await page.waitForTimeout(250)
  const allows = page.locator('textarea[aria-label="Connector tool allows"]'); await allows.fill('github:send_note'); await page.waitForTimeout(400)
  assert.equal((await page.evaluate(() => window.api.loadSettings())).mcpToolAllowlist?.includes('github:send_note'), true)
  await app.close(); app = await launch(); page = await app.firstWindow(); await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /Customize \/ Settings|Settings/ }).first().click(); await page.waitForTimeout(300); await page.getByRole('button', { name: 'Tools & Approvals', exact: true }).click(); await page.waitForTimeout(250)
  assert.equal(await page.locator('textarea[aria-label="Connector tool allows"]').inputValue(), 'github:send_note')
  await page.screenshot({ path: path.join(output, 'always-allow-persisted.png') })
  await page.locator('textarea[aria-label="Connector tool allows"]').fill(''); await page.waitForTimeout(400)
  await app.close(); app = await launch(); page = await app.firstWindow(); await page.waitForTimeout(1000); await page.getByRole('button', { name: /Customize \/ Settings|Settings/ }).first().click(); await page.waitForTimeout(300); await page.getByRole('button', { name: 'Tools & Approvals', exact: true }).click(); await page.waitForTimeout(250)
  assert.equal(await page.locator('textarea[aria-label="Connector tool allows"]').inputValue(), '')
  console.log(JSON.stringify({ status: 'pass', scannedFiles: connectedFiles, plaintextTokenMatches: 0, revokeCalls: fixture.stats.revokes, alwaysAllowPersisted: true, alwaysAllowRemoved: true }))
} finally {
  await app.close().catch(() => {}); await fixture.close(); await fs.rm(root, { recursive: true, force: true })
}
