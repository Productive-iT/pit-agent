/**
 * Local-only real-app check for chat @-mentions (#89).
 * Not part of CI and not part of `npm run smoke`.
 *
 *   npm.cmd run build
 *   node scripts/smoke-mentions.mjs
 *
 * Launches the built Electron app with an isolated profile, a temp git workspace,
 * a local QA embedder (VD_AGENT_QA_EMBEDDER=hash), and a fake loopback chat server
 * on 127.0.0.1 only. No network calls leave the machine.
 */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-mentions-smoke-'))
const userData = path.join(tempRoot, 'user-data')
const workspace = path.join(tempRoot, 'workspace')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(path.join(workspace, 'src'), { recursive: true })
fs.mkdirSync(path.join(workspace, 'docs'), { recursive: true })

const SEARCH_SOURCE = [
  'export function binarySearch(sorted: number[], target: number): number {',
  '  let low = 0',
  '  let high = sorted.length - 1',
  '  while (low <= high) {',
  '    const mid = Math.floor((low + high) / 2)',
  '    if (sorted[mid] === target) return mid',
  '    if (sorted[mid] < target) low = mid + 1',
  '    else high = mid - 1',
  '  }',
  '  return -1',
  '}',
  '',
].join('\n')
const MATH_SOURCE = 'export function addNumbers(a: number, b: number) { return a + b }\n'
const LARGE_SOURCE = Array.from({ length: 160 }, (_, index) => `export const largeValue${index} = ${index} // filler line for mention trimming`).join('\n') + '\n'
fs.writeFileSync(path.join(workspace, 'src', 'search.ts'), SEARCH_SOURCE)
fs.writeFileSync(path.join(workspace, 'src', 'math.ts'), MATH_SOURCE)
fs.writeFileSync(path.join(workspace, 'src', 'large.ts'), LARGE_SOURCE)
fs.writeFileSync(path.join(workspace, 'docs', 'guide.md'), '# Fixture guide\n\nHow mentions attach local context.\n')
fs.writeFileSync(path.join(workspace, 'README.md'), '# Mentions fixture\n\nWorkspace for chat @-mention smoke.\n')
fs.writeFileSync(path.join(workspace, '.gitignore'), '.env\n')
fs.writeFileSync(path.join(workspace, '.env'), 'SECRET_TOKEN=must_never_attach\n')
fs.writeFileSync(path.join(workspace, 'server.key'), 'PRIVATE KEY\n')

const git = (args) => execSync(`git ${args}`, { cwd: workspace, stdio: 'ignore' })
try {
  git('init -q')
  git('config user.email smoke@example.test')
  git('config user.name "Smoke Test"')
  git('config core.autocrlf false')
  git('add -A')
  git('add -f .env')
  git('commit -q -m "fixture baseline"')
} catch (error) {
  console.error(`ERROR  could not prepare git fixture: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
// Working tree changes so the working-tree diff mention has content, including a tracked .env change.
fs.writeFileSync(path.join(workspace, 'src', 'math.ts'), `${MATH_SOURCE}export function subtractNumbers(a: number, b: number) { return a - b }\n`)
fs.writeFileSync(path.join(workspace, '.env'), 'SECRET_TOKEN=rotated_secret_value_9f3a\n')
fs.writeFileSync(path.join(userData, 'recent-workspaces.json'), JSON.stringify({ version: 1, paths: [workspace] }, null, 2))

const electronPath = createRequire(import.meta.url)('electron')
const env = Object.fromEntries(
  ['PATH', 'SystemRoot', 'WINDIR', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'USERPROFILE']
    .map((key) => [key, process.env[key]])
    .filter(([, value]) => value),
)
Object.assign(env, { VD_AGENT_DISABLE_ENV_IMPORT: '1', VD_AGENT_QA_DIALOGS: '1', VD_AGENT_QA_EMBEDDER: 'hash' })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
}
function assert(name, ok, detail = '') {
  check(name, ok, detail)
  if (!ok) throw new Error(`Assertion failed: ${name}${detail ? ` (${detail})` : ''}`)
}

function lastUserContent(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const user = [...messages].reverse().find((message) => message?.role === 'user')
  if (typeof user?.content === 'string') return user.content
  if (Array.isArray(user?.content)) return user.content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('\n')
  return ''
}

const mockRequests = []
const mockServer = http.createServer((req, res) => {
  if (req.method !== 'POST' || !String(req.url || '').endsWith('/chat/completions')) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end('{"error":"not found"}')
    return
  }
  let raw = ''
  req.on('data', (chunk) => { raw += chunk })
  req.on('end', () => {
    let body = {}
    try { body = JSON.parse(raw) } catch { /* keep empty body */ }
    mockRequests.push({ at: Date.now(), path: req.url, body, userContent: lastUserContent(body) })
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache')
    res.flushHeaders?.()
    const chunks = ['Attached context received.']
    let index = 0
    const timer = setInterval(() => {
      if (index < chunks.length) {
        res.write(`data: ${JSON.stringify({ id: 'mock-mentions', choices: [{ index: 0, delta: { content: chunks[index++] }, finish_reason: null }] })}\n\n`)
        return
      }
      clearInterval(timer)
      res.write('data: [DONE]\n\n')
      res.end()
    }, 60)
  })
})
await new Promise((resolve, reject) => {
  mockServer.once('error', reject)
  mockServer.listen(0, '127.0.0.1', resolve)
})
const mockPort = mockServer.address().port
const settingsFile = path.join(userData, 'settings.json')
{
  const settings = {
    providers: [{
      id: 'ollama',
      name: 'Ollama (Local)',
      apiKey: 'ollama',
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      model: 'mock-model',
      freeTier: true,
    }],
    activeProvider: 'ollama',
    workspacePath: workspace,
    teamMode: 'off',
    memoryEnabled: false,
    autoVerifyFix: false,
    workspaceRulesEnabled: false,
  }
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2))
}

let app = null
let failed = false

async function launchApp() {
  const launched = await electron.launch({
    executablePath: electronPath,
    args: ['.', '--vd-qa-dialogs', `--user-data-dir=${userData}`],
    cwd: root,
    env,
  })
  const page = await launched.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => (document.getElementById('root')?.children.length ?? 0) > 0, undefined, { timeout: 30_000 })
  const skip = page.getByRole('button', { name: 'Skip use defaults', exact: true })
  const settingsNav = page.getByRole('button', { name: 'Customize / Settings', exact: true })
  await Promise.race([
    skip.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {}),
    settingsNav.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {}),
  ])
  if (await skip.isVisible().catch(() => false)) {
    await skip.click()
    await skip.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
  }
  await settingsNav.waitFor({ state: 'visible', timeout: 30_000 })
  return { app: launched, page }
}
async function stopApp(target) {
  if (!target) return
  const pid = target.process()?.pid
  await Promise.race([
    target.evaluate(({ app: electronApp }) => { electronApp.exit(0) }).catch(() => {}),
    sleep(2000),
  ])
  if (process.platform === 'win32' && pid) {
    try { execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' }) } catch { /* already gone */ }
  } else if (pid) {
    try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
  }
  await sleep(600)
}
async function waitFor(label, predicate, timeoutMs = 15_000, intervalMs = 100) {
  const start = Date.now()
  let last
  while (Date.now() - start < timeoutMs) {
    try { last = await predicate() } catch { last = undefined }
    if (last) return last
    await sleep(intervalMs)
  }
  return last
}

try {
  const launched = await launchApp()
  app = launched.app
  const page = launched.page
  const input = page.getByLabel('Chat message input', { exact: true })
  await input.waitFor({ state: 'visible', timeout: 20_000 })
  const menu = page.getByRole('menu', { name: 'Add to chat' })
  const menuItems = () => menu.getByRole('menuitem')

  const initialSettings = await page.evaluate(() => window.api.loadSettings())
  assert('(0) default mention budget is 12000 tokens', initialSettings?.mentionBudgetTokens === 12000, `budget=${initialSettings?.mentionBudgetTokens}`)

  // ── (a) @ menu lists files, folders, symbols, and diffs; (f) .env is never offered ──
  await input.fill('@')
  await menu.waitFor({ state: 'visible', timeout: 8000 })
  await waitFor('symbols loaded in @ menu', async () => (await menuItems().allInnerTexts()).some((text) => /binarySearch/.test(text)), 10_000)
  const initialMenuTexts = await menuItems().allInnerTexts()
  const joinedInitialMenu = initialMenuTexts.join('\n')
  assert('(a) @ menu lists file, folder, symbol and diff groups with items',
    /Files/i.test(await menu.innerText()) && /Folders/i.test(await menu.innerText()) && /Symbols/i.test(await menu.innerText()) && /Git diff/i.test(await menu.innerText())
      && initialMenuTexts.some((text) => /src\/search\.ts/.test(text))
      && initialMenuTexts.some((text) => /Folder tree listing/.test(text))
      && initialMenuTexts.some((text) => /binarySearch/.test(text))
      && initialMenuTexts.some((text) => /Working tree diff/.test(text))
      && initialMenuTexts.some((text) => /Staged diff/.test(text)),
    `items=${initialMenuTexts.length}`)
  assert('(f) .env and key files are not offered in the @ menu',
    !/\.env/.test(joinedInitialMenu) && !/server\.key/.test(joinedInitialMenu) && !joinedInitialMenu.includes('SECRET_TOKEN'),
    `leaked=${/\.env|server\.key/.test(joinedInitialMenu)}`)

  // (e, off) @codebase is hidden while the semantic index is off.
  await input.fill('@code')
  await menu.waitFor({ state: 'visible', timeout: 5000 })
  await sleep(300)
  const offCodebaseTexts = await menuItems().allInnerTexts()
  assert('(e) @codebase is absent from the @ menu while the semantic index is off',
    !offCodebaseTexts.some((text) => /codebase/i.test(text)),
    `items=${JSON.stringify(offCodebaseTexts.map((text) => text.split('\n')[0]).slice(0, 5))}`)

  // ── (b) Add chips for file, folder, symbol, diff; remove one chip ──
  await input.fill('@src/app') // no app.ts in fixture; re-type to reset menu
  await input.fill('@search.ts')
  await menu.getByRole('menuitem', { name: /src\/search\.ts/ }).first().click()
  const chips = page.getByLabel('Attached context', { exact: true })
  await chips.waitFor({ state: 'visible', timeout: 8000 })
  const fileChipText = await chips.innerText()
  assert('(b) selecting a file mention adds a chip with kind, name and estimated tokens',
    /file/i.test(fileChipText) && /search\.ts/.test(fileChipText) && /~\d[\d,]* tok/.test(fileChipText),
    `chip=${JSON.stringify(fileChipText.replace(/\s+/g, ' ').slice(0, 100))}`)

  await input.fill('@src')
  await menu.getByRole('menuitem', { name: /src Folder tree listing/ }).first().click()
  await waitFor('folder chip', async () => /folder/i.test(await chips.innerText()) && /src/.test(await chips.innerText()), 8000)
  await input.fill('@binary')
  await menu.getByRole('menuitem', { name: /binarySearch/ }).first().click()
  await waitFor('symbol chip', async () => /symbol/i.test(await chips.innerText()) && /binarySearch/.test(await chips.innerText()), 8000)
  await input.fill('@work')
  await menu.getByRole('menuitem', { name: /Working tree diff/ }).first().click()
  await waitFor('diff chip', async () => /Working tree diff/.test(await chips.innerText()), 8000)
  const allChipText = await chips.innerText()
  assert('(b) folder, symbol and diff mentions each add a removable chip',
    /Folder tree listing|folder/i.test(allChipText) && /binarySearch/.test(allChipText) && /Working tree diff/.test(allChipText)
      && (await chips.getByRole('button').count()) === 4,
    `buttons=${await chips.getByRole('button').count()}`)

  await page.getByRole('button', { name: 'Remove mention search.ts', exact: true }).click()
  await waitFor('file chip removed', async () => !/search\.ts/.test(await chips.innerText()), 5000)
  const afterRemove = await chips.innerText()
  assert('(b) removing a chip drops only that mention',
    !/search\.ts/.test(afterRemove) && /binarySearch/.test(afterRemove) && /Working tree diff/.test(afterRemove) && (await chips.getByRole('button').count()) === 3,
    `remaining=${JSON.stringify(afterRemove.replace(/\s+/g, ' ').slice(0, 120))}`)

  // ── (c) Sending carries the attached context in the outgoing chat request ──
  const beforeSendCount = mockRequests.length
  await input.fill('Explain the attached context')
  await page.getByRole('button', { name: '➤', exact: true }).click()
  const sentRequest = await waitFor('chat request with attached context', async () => {
    const found = mockRequests.slice(beforeSendCount).find((request) => request.userContent.includes('Explain the attached context'))
    return found || null
  }, 15_000)
  assert('(c) the outgoing request carries the resolved folder, symbol and diff context',
    !!sentRequest
      && sentRequest.userContent.includes('Attached context:')
      && sentRequest.userContent.includes('[folder] src')
      && sentRequest.userContent.includes('Top files:')
      && sentRequest.userContent.includes('[symbol] binarySearch')
      && sentRequest.userContent.includes('binarySearch(sorted: number[]')
      && sentRequest.userContent.includes('[git diff] working tree')
      && sentRequest.userContent.includes('subtractNumbers')
      && sentRequest.userContent.includes('(1 excluded file omitted)')
      && !sentRequest.userContent.includes('.env')
      && !sentRequest.userContent.includes('SECRET_TOKEN')
      && !sentRequest.userContent.includes('rotated_secret_value_9f3a')
      && !sentRequest.userContent.includes('largeValue0'),
    `length=${sentRequest?.userContent.length} hasFolder=${sentRequest?.userContent.includes('[folder] src')} hasSymbol=${sentRequest?.userContent.includes('[symbol] binarySearch')} hasDiff=${sentRequest?.userContent.includes('[git diff] working tree')}`)
  await waitFor('chips cleared after send', async () => !(await page.getByLabel('Attached context', { exact: true }).count()), 5000)
  await waitFor('assistant reply', async () => (await page.getByText('Attached context received.').count()) > 0, 8000)

  // ── (d) Over budget trims the largest file, then blocks the send ──
  await page.evaluate(async () => {
    const current = await window.api.loadSettings()
    await window.api.saveSettings({ ...current, mentionBudgetTokens: 150 })
  })
  assert('(d) mention budget setting saves to 150 tokens', (await page.evaluate(() => window.api.loadSettings()))?.mentionBudgetTokens === 150)

  await input.fill('@large')
  await menu.getByRole('menuitem', { name: /src\/large\.ts/ }).first().click()
  const trimmedWait = await waitFor('trimmed chip note', async () => {
    const note = page.getByTestId('mention-trimmed')
    return (await note.count()) > 0 ? (await note.first().innerText()).trim() : null
  }, 8000)
  const trimmedChipText = await chips.innerText()
  assert('(d) over budget trims the largest file and shows a visible trimmed chip note',
    trimmedWait === 'trimmed' && /large\.ts/.test(trimmedChipText) && (await page.getByTestId('mention-error').count()) === 0,
    `note=${JSON.stringify(trimmedWait)} chip=${JSON.stringify(trimmedChipText.replace(/\s+/g, ' ').slice(0, 120))}`)

  await input.fill('@src')
  await menu.getByRole('menuitem', { name: /src Folder tree listing/ }).first().click()
  const overBudgetMessage = await waitFor('over-budget error', async () => {
    const alert = page.getByTestId('mention-error')
    return (await alert.count()) > 0 ? (await alert.first().innerText()).trim() : null
  }, 8000)
  const requestsBeforeBlocked = mockRequests.length
  await input.fill('This send must be blocked')
  await input.press('Enter')
  await sleep(800)
  const sendDisabled = await page.getByRole('button', { name: '➤', exact: true }).isDisabled()
  assert('(d) when trimming still does not fit, send is blocked with a clear message',
    /over the 150-token mention budget/.test(overBudgetMessage || '') && sendDisabled && mockRequests.length === requestsBeforeBlocked,
    `message=${JSON.stringify(overBudgetMessage)} disabled=${sendDisabled} newRequests=${mockRequests.length - requestsBeforeBlocked}`)

  // Clear chips and restore the budget before the semantic index check.
  await page.evaluate(async () => {
    const current = await window.api.loadSettings()
    await window.api.saveSettings({ ...current, mentionBudgetTokens: 12000 })
  })
  while ((await page.getByRole('button', { name: /^Remove mention / }).count()) > 0) {
    await page.getByRole('button', { name: /^Remove mention / }).first().click()
    await sleep(200)
  }
  await input.fill('')

  // ── (e, on) Enable the semantic index, then @codebase appears and uses semantic top 8 chunks ──
  await page.getByRole('button', { name: 'Customize / Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Context & Rules', exact: true }).click()
  const indexToggle = page.getByRole('checkbox', { name: 'Semantic codebase index', exact: true })
  await indexToggle.waitFor({ state: 'visible', timeout: 15_000 })
  await indexToggle.click()
  const readyStatus = await waitFor('semantic index ready', async () => {
    const status = await page.evaluate(() => window.api.semanticIndexStatus())
    return status?.state === 'ready' ? status : null
  }, 25_000)
  assert('(e) enabling the semantic index builds it to ready', readyStatus?.state === 'ready', `state=${readyStatus?.state} files=${readyStatus?.files}`)
  await page.locator('.pit-settings-back').click()
  await input.waitFor({ state: 'visible', timeout: 10_000 })

  await input.fill('@codebase')
  await menu.waitFor({ state: 'visible', timeout: 8000 })
  const codebaseItem = menu.getByRole('menuitem', { name: /@codebase/ }).first()
  await codebaseItem.waitFor({ state: 'visible', timeout: 8000 })
  await codebaseItem.click()
  await waitFor('codebase chip', async () => /codebase/i.test(await chips.innerText()), 8000)
  const beforeCodebaseSend = mockRequests.length
  await input.fill('How does binarySearch work?')
  await page.getByRole('button', { name: '➤', exact: true }).click()
  const codebaseRequest = await waitFor('codebase chat request', async () => {
    const found = mockRequests.slice(beforeCodebaseSend).find((request) => request.userContent.includes('How does binarySearch work?'))
    return found || null
  }, 15_000)
  assert('(e) @codebase is offered when ready and attaches top semantic chunks',
    !!codebaseRequest
      && codebaseRequest.userContent.includes('Attached context:')
      && /\[codebase\] "How does binarySearch work\?" \(top [1-8] chunks from the local semantic index\)/.test(codebaseRequest.userContent)
      && codebaseRequest.userContent.includes('src/search.ts')
      && !codebaseRequest.userContent.includes('(no semantic matches)'),
    `hasCodebase=${codebaseRequest?.userContent.includes('[codebase]')} hasSearch=${codebaseRequest?.userContent.includes('src/search.ts')} snippet=${JSON.stringify(codebaseRequest?.userContent.slice(codebaseRequest?.userContent.indexOf('[codebase]'), codebaseRequest?.userContent.indexOf('[codebase]') + 180))}`)
} catch (error) {
  failed = true
  console.error(`ERROR  ${error instanceof Error ? error.message : String(error)}`)
} finally {
  await stopApp(app)
  try { mockServer.close() } catch { /* best effort */ }
  try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* best effort */ }
}

const passed = results.filter((item) => item.ok).length
console.log(`\nMentions smoke: ${passed}/${results.length} passed (${stamp})`)
if (failed || passed !== results.length) process.exit(1)
