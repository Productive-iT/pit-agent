/**
 * Local-only real-app check for inline ghost-text completions (#86).
 * Not part of CI and not part of `npm run smoke`.
 *
 *   npm.cmd run build
 *   node scripts/smoke-inline.mjs
 *
 * Launches the built Electron app with an isolated profile, a temp workspace
 * (demo.ts and demo.py) and a mock Ollama server on 127.0.0.1 only.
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
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-inline-smoke-'))
const userData = path.join(tempRoot, 'user-data')
const workspace = path.join(tempRoot, 'workspace')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(workspace, { recursive: true })
fs.writeFileSync(path.join(workspace, 'demo.ts'), 'const answer = ')
fs.writeFileSync(path.join(workspace, 'demo.py'), 'def add(a, b):\n    return ')
fs.writeFileSync(path.join(userData, 'recent-workspaces.json'), JSON.stringify({ version: 1, paths: [workspace] }, null, 2))

const electronPath = createRequire(import.meta.url)('electron')
const env = Object.fromEntries(
  ['PATH', 'SystemRoot', 'WINDIR', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'USERPROFILE']
    .map((key) => [key, process.env[key]])
    .filter(([, value]) => value),
)
Object.assign(env, { VD_AGENT_DISABLE_ENV_IMPORT: '1', VD_AGENT_QA_DIALOGS: '1' })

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

function inlineUserContent(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const user = [...messages].reverse().find((message) => message?.role === 'user')
  return typeof user?.content === 'string' ? user.content : ''
}
function prefixFromPrompt(content) {
  const startMark = '<BEFORE_CURSOR>\n'
  const endMark = '\n<AFTER_CURSOR>'
  const start = content.indexOf(startMark)
  const end = content.indexOf(endMark)
  if (start < 0 || end < 0) return ''
  return content.slice(start + startMark.length, end)
}
function mockReply(body) {
  const prefix = prefixFromPrompt(inlineUserContent(body))
  const line = prefix.slice(prefix.lastIndexOf('\n') + 1).trim()
  if (line.endsWith('const total =')) return '99'
  if (line.endsWith('const third = 5')) return ' + 1'
  if (line.endsWith('return a')) return ' + b'
  if (line === '8') return '88'
  return '42'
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
    mockRequests.push({ at: Date.now(), url: req.url, body })
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({
      id: 'mock-inline',
      choices: [{ index: 0, message: { role: 'assistant', content: mockReply(body) }, finish_reason: 'stop' }],
    }))
  })
})
await new Promise((resolve, reject) => {
  mockServer.once('error', reject)
  mockServer.listen(0, '127.0.0.1', resolve)
})
const mockPort = mockServer.address().port
const localBaseUrl = `http://127.0.0.1:${mockPort}/v1`
const nonLocalBaseUrl = `http://[::ffff:127.0.0.1]:${mockPort}/v1`
const settingsFile = path.join(userData, 'settings.json')

function writeInitialSettings() {
  const settings = {
    providers: [{
      id: 'ollama',
      name: 'Ollama (Local)',
      apiKey: 'ollama',
      baseUrl: localBaseUrl,
      model: 'mock-model',
      freeTier: true,
    }],
    activeProvider: 'ollama',
    workspacePath: workspace,
  }
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2))
}

const launchedApps = []
async function launchApp() {
  const app = await electron.launch({
    executablePath: electronPath,
    args: ['.', '--vd-qa-dialogs', `--user-data-dir=${userData}`],
    cwd: root,
    env,
  })
  launchedApps.push(app)
  const page = await app.firstWindow()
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
  return { app, page }
}
async function stopApp(app) {
  if (!app) return
  const pid = app.process()?.pid
  await Promise.race([
    app.evaluate(({ app: electronApp }) => { electronApp.exit(0) }).catch(() => {}),
    sleep(2000),
  ])
  if (process.platform === 'win32' && pid) {
    try { execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' }) } catch { /* already gone */ }
  } else if (pid) {
    try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
  }
  await sleep(600)
}

async function editorSnapshot(page, paneLabel = null) {
  return page.evaluate((label) => {
    const monaco = window.__VD_MONACO
    if (!monaco?.editor?.getEditors) return { ready: false, editors: [] }
    const editors = monaco.editor.getEditors().map((editor) => {
      const dom = editor.getDomNode()
      const model = editor.getModel()
      const paneEl = dom?.closest?.('.vd-editor-pane')
      const pane = paneEl?.getAttribute('aria-label') || ''
      const scope = label ? (pane === label ? dom : null) : dom
      const ghostEls = scope ? [...scope.querySelectorAll('.ghost-text-decoration, .ghost-text-decoration-preview')] : []
      return {
        pane,
        uri: model?.uri?.toString?.() || '',
        language: model?.getLanguageId?.() || '',
        value: model?.getValue?.() || '',
        ghost: ghostEls.map((el) => (el.textContent || '').replace(/\u00a0/g, ' ')).join(''),
        hasGhost: ghostEls.length > 0,
        hasCommitAction: !!editor.getAction?.('editor.action.inlineSuggest.commit'),
        hasHideAction: !!editor.getAction?.('editor.action.inlineSuggest.hide'),
        focused: editor.hasTextFocus?.() === true,
      }
    })
    return { ready: editors.length > 0, editors }
  }, paneLabel)
}
function pickEditor(snapshot, paneLabel, uriPart) {
  if (!snapshot?.editors) return null
  const candidates = paneLabel ? snapshot.editors.filter((item) => item.pane === paneLabel) : snapshot.editors
  return candidates.find((item) => !uriPart || item.uri.includes(uriPart)) || null
}
async function pollEditor(page, paneLabel, uriPart, predicate = () => true, timeoutMs = 15_000) {
  const start = Date.now()
  let last = null
  let lastSnapshot = null
  while (Date.now() - start < timeoutMs) {
    lastSnapshot = await editorSnapshot(page, paneLabel).catch(() => null)
    last = pickEditor(lastSnapshot, paneLabel, uriPart)
    if (last && predicate(last)) return last
    await sleep(100)
  }
  throw new Error(`Editor wait timed out (pane=${paneLabel}, uri=${uriPart}). Last=${JSON.stringify(last)} snapshot=${JSON.stringify(lastSnapshot)}`)
}
async function currentEditor(page, paneLabel, uriPart) {
  return pickEditor(await editorSnapshot(page, paneLabel), paneLabel, uriPart)
}
async function focusEnd(page, paneLabel, uriPart) {
  const result = await page.evaluate(({ label, part }) => {
    const monaco = window.__VD_MONACO
    if (!monaco?.editor?.getEditors) return { ok: false, reason: 'no monaco' }
    const target = monaco.editor.getEditors().find((editor) => {
      const pane = editor.getDomNode()?.closest?.('.vd-editor-pane')?.getAttribute('aria-label') || ''
      const uri = editor.getModel()?.uri?.toString?.() || ''
      return (!label || pane === label) && (!part || uri.includes(part))
    })
    if (!target) return { ok: false, reason: 'no matching editor' }
    const model = target.getModel()
    const line = model.getLineCount()
    target.setPosition({ lineNumber: line, column: model.getLineMaxColumn(line) })
    target.focus()
    return { ok: true }
  }, { label: paneLabel, part: uriPart })
  if (!result.ok) throw new Error(`focusEnd failed: ${JSON.stringify(result)}`)
  await sleep(80)
}
async function openMainFile(page, name) {
  const expand = page.locator('[aria-label="Open tools panel"]')
  if (await expand.count()) {
    await expand.first().click()
    await sleep(250)
  }
  const filesTab = page.locator('[role="tab"][aria-label="Files"]')
  await filesTab.first().waitFor({ state: 'visible', timeout: 15_000 })
  await filesTab.first().click()
  const item = page.locator('.file-tree-item', { hasText: name }).first()
  await item.waitFor({ state: 'visible', timeout: 20_000 })
  await item.click()
}
async function waitForSettings(page, predicate, timeoutMs = 8000) {
  const start = Date.now()
  let last = null
  while (Date.now() - start < timeoutMs) {
    last = await page.evaluate(() => window.api.loadSettings()).catch(() => null)
    if (last && predicate(last)) return last
    await sleep(100)
  }
  return last
}

let app1 = null
let app2 = null
let failed = false

try {
  // ── Launch 1: defaults, toggle on, main-window ghost text, split pane, second language ──
  writeInitialSettings()
  const launched = await launchApp()
  app1 = launched.app
  const page = launched.page

  const initialSettings = await page.evaluate(() => window.api.loadSettings())
  check('(prep) stored defaults: inline suggestions and remote opt-in are off',
    initialSettings?.inlineSuggestionsEnabled === false && initialSettings?.inlineSuggestionsAllowRemote === false,
    `enabled=${initialSettings?.inlineSuggestionsEnabled} remote=${initialSettings?.inlineSuggestionsAllowRemote}`)

  // (a) Defaults: typing sends no request and shows no ghost text.
  await openMainFile(page, 'demo.ts')
  await pollEditor(page, 'Editor pane 1', 'demo.ts', (editor) => editor.hasCommitAction && editor.hasHideAction)
  check('(prep) inline completion editor actions exist (contribution loaded)', true)
  const beforeA = mockRequests.length
  await focusEnd(page, 'Editor pane 1', 'demo.ts')
  await page.keyboard.type('1')
  await sleep(1400)
  const stateA = await currentEditor(page, 'Editor pane 1', 'demo.ts')
  assert('(a) defaults: typing sends 0 mock requests', mockRequests.length === beforeA, `requests=${mockRequests.length - beforeA}`)
  assert('(a) defaults: no ghost text renders', !!stateA && !stateA.hasGhost, `ghost=${JSON.stringify(stateA?.ghost)} tail=${JSON.stringify((stateA?.value || '').slice(-30))}`)

  // Turn Inline suggestions on from the Settings UI. Remote stays off.
  await page.getByRole('button', { name: 'Customize / Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Context & Rules', exact: true }).click()
  const inlineToggle = page.getByRole('checkbox', { name: 'Inline suggestions', exact: true })
  const remoteToggle = page.getByRole('checkbox', { name: 'Allow non-local inline providers', exact: true })
  await inlineToggle.waitFor({ state: 'visible', timeout: 15_000 })
  const uiDefaultsOff = !(await inlineToggle.isChecked()) && !(await remoteToggle.isChecked())
  check('(prep) UI defaults: both inline toggles are unchecked', uiDefaultsOff)
  await inlineToggle.click()
  const savedAfterToggle = await waitForSettings(page, (settings) => settings?.inlineSuggestionsEnabled === true)
  await page.waitForFunction(() => document.querySelector('input[aria-label="Inline suggestions"]')?.checked === true, undefined, { timeout: 8000 }).catch(() => {})
  assert('(prep) Inline suggestions toggle saves on; remote opt-in stays off',
    savedAfterToggle?.inlineSuggestionsEnabled === true && savedAfterToggle?.inlineSuggestionsAllowRemote === false,
    `enabled=${savedAfterToggle?.inlineSuggestionsEnabled} remote=${savedAfterToggle?.inlineSuggestionsAllowRemote}`)
  await page.locator('.pit-settings-back').click()
  await openMainFile(page, 'demo.ts')
  await pollEditor(page, 'Editor pane 1', 'demo.ts', (editor) => editor.hasCommitAction && editor.value.includes('const answer = 1'))

  // (b) Inline suggestions on: typing sends 1 request and ghost text renders.
  const beforeB = mockRequests.length
  await focusEnd(page, 'Editor pane 1', 'demo.ts')
  await page.keyboard.press('Enter')
  await page.keyboard.type('const total = ')
  const ghostB = await pollEditor(page, 'Editor pane 1', 'demo.ts', (editor) => editor.hasGhost && editor.ghost.includes('99'), 8000)
  const requestsB = mockRequests.slice(beforeB)
  assert('(b) typing sends 1 mock request and renders ghost text',
    requestsB.length === 1 && ghostB.ghost.trim() === '99',
    `requests=${requestsB.length} ghost=${JSON.stringify(ghostB.ghost)} maxTokens=${requestsB[0]?.body?.max_tokens}`)

  // (c) Tab inserts the ghost text.
  await page.keyboard.press('Tab')
  const afterTab = await pollEditor(page, 'Editor pane 1', 'demo.ts', (editor) => editor.value.includes('const total = 99'), 5000)
  assert('(c) Tab inserts the ghost text',
    afterTab.value.includes('const total = 99'),
    `tail=${JSON.stringify(afterTab.value.slice(-60))}`)
  await sleep(900)
  if ((await currentEditor(page, 'Editor pane 1', 'demo.ts'))?.hasGhost) {
    await page.keyboard.press('Escape')
    await sleep(300)
  }

  // (d) Esc hides ghost text without inserting it.
  await focusEnd(page, 'Editor pane 1', 'demo.ts')
  await page.keyboard.press('Enter')
  await page.keyboard.type('const third = ')
  const ghostD = await pollEditor(page, 'Editor pane 1', 'demo.ts', (editor) => editor.hasGhost && editor.ghost.includes('42'), 8000)
  assert('(d) ghost text shows before Escape', ghostD.hasGhost, `ghost=${JSON.stringify(ghostD.ghost)}`)
  await page.keyboard.press('Escape')
  await sleep(500)
  const afterEsc = await currentEditor(page, 'Editor pane 1', 'demo.ts')
  assert('(d) Esc hides ghost text and inserts nothing',
    !!afterEsc && !afterEsc.hasGhost && !afterEsc.value.includes('const third = 42'),
    `ghost=${JSON.stringify(afterEsc?.ghost)} tail=${JSON.stringify((afterEsc?.value || '').slice(-50))}`)

  // (e1) Split pane 2 (Code window): ghost text, Tab, Esc.
  const newWindowPromise = app1.waitForEvent('window', { timeout: 30_000 })
  await page.evaluate(() => window.api.openIdeWindow())
  const ide = await newWindowPromise
  await ide.bringToFront().catch(() => {})
  await ide.waitForLoadState('domcontentloaded')
  await ide.locator('[aria-label="Code workspace"]').waitFor({ state: 'visible', timeout: 30_000 })
  await ide.locator('[role="treeitem"][aria-label="demo.ts"]').waitFor({ state: 'visible', timeout: 20_000 })
  const idePane1Before = await currentEditor(ide, 'Editor pane 1', 'demo.ts').catch(() => null)
  if (!idePane1Before) await ide.locator('[role="treeitem"][aria-label="demo.ts"]').click()
  await pollEditor(ide, 'Editor pane 1', 'demo.ts', (editor) => editor.hasCommitAction, 15_000)

  await ide.getByRole('menuitem', { name: 'View', exact: true }).click()
  await ide.getByRole('menuitem', { name: 'Split Right', exact: true }).click()
  await pollEditor(ide, 'Editor pane 2', 'demo.ts', (editor) => editor.hasCommitAction, 15_000)

  const beforeE1 = mockRequests.length
  await focusEnd(ide, 'Editor pane 2', 'demo.ts')
  await ide.keyboard.press('5')
  const ghostE1 = await pollEditor(ide, 'Editor pane 2', 'demo.ts', (editor) => editor.hasGhost && editor.ghost.includes('+ 1'), 8000)
  const requestsE1 = mockRequests.slice(beforeE1)
  assert('(e) split pane 2: typing sends 1 mock request and renders ghost text',
    requestsE1.length === 1 && ghostE1.ghost.trim() === '+ 1',
    `requests=${requestsE1.length} ghost=${JSON.stringify(ghostE1.ghost)}`)
  await ide.keyboard.press('Tab')
  const tabE1 = await pollEditor(ide, 'Editor pane 2', 'demo.ts', (editor) => editor.value.includes('const third = 5 + 1'), 5000)
  assert('(e) split pane 2: Tab inserts the ghost text', tabE1.value.includes('const third = 5 + 1'), `tail=${JSON.stringify(tabE1.value.slice(-60))}`)
  await sleep(1200)
  if ((await currentEditor(ide, 'Editor pane 2', 'demo.ts'))?.hasGhost) {
    await ide.keyboard.press('Escape')
    await sleep(300)
  }
  await focusEnd(ide, 'Editor pane 2', 'demo.ts')
  await ide.keyboard.press('Enter')
  await ide.keyboard.press('8')
  await pollEditor(ide, 'Editor pane 2', 'demo.ts', (editor) => editor.hasGhost && editor.ghost.includes('88'), 8000)
  await ide.keyboard.press('Escape')
  await sleep(500)
  const escE1 = await currentEditor(ide, 'Editor pane 2', 'demo.ts')
  assert('(e) split pane 2: Esc hides ghost text and inserts nothing',
    !!escE1 && !escE1.hasGhost && !escE1.value.includes('88'),
    `ghost=${JSON.stringify(escE1?.ghost)} tail=${JSON.stringify((escE1?.value || '').slice(-50))}`)

  // (e2) Second language: demo.py in pane 1, ghost text, Tab, Esc.
  await ide.locator('[aria-label="Editor pane 1"] .monaco-editor').click({ position: { x: 30, y: 30 } })
  await ide.locator('[role="treeitem"][aria-label="demo.py"]').click()
  await pollEditor(ide, 'Editor pane 1', 'demo.py', (editor) => editor.hasCommitAction, 15_000)
  const beforeE2 = mockRequests.length
  await focusEnd(ide, 'Editor pane 1', 'demo.py')
  await ide.keyboard.press('a')
  const ghostE2 = await pollEditor(ide, 'Editor pane 1', 'demo.py', (editor) => editor.hasGhost && editor.ghost.includes('+ b'), 8000)
  const requestsE2 = mockRequests.slice(beforeE2)
  assert('(e) second language (.py): typing sends 1 mock request and renders ghost text',
    requestsE2.length === 1 && ghostE2.ghost.trim() === '+ b',
    `requests=${requestsE2.length} ghost=${JSON.stringify(ghostE2.ghost)} language=${ghostE2.language}`)
  await ide.keyboard.press('Tab')
  const tabE2 = await pollEditor(ide, 'Editor pane 1', 'demo.py', (editor) => editor.value.includes('return a + b'), 5000)
  assert('(e) second language (.py): Tab inserts the ghost text', tabE2.value.includes('return a + b'), `tail=${JSON.stringify(tabE2.value.slice(-60))}`)
  await sleep(1200)
  if ((await currentEditor(ide, 'Editor pane 1', 'demo.py'))?.hasGhost) {
    await ide.keyboard.press('Escape')
    await sleep(300)
  }
  await focusEnd(ide, 'Editor pane 1', 'demo.py')
  await ide.keyboard.press('Enter')
  await ide.keyboard.press('8')
  await pollEditor(ide, 'Editor pane 1', 'demo.py', (editor) => editor.hasGhost && editor.ghost.includes('88'), 8000)
  await ide.keyboard.press('Escape')
  await sleep(500)
  const escE2 = await currentEditor(ide, 'Editor pane 1', 'demo.py')
  assert('(e) second language (.py): Esc hides ghost text and inserts nothing',
    !!escE2 && !escE2.hasGhost && !escE2.value.includes('88'),
    `ghost=${JSON.stringify(escE2?.ghost)} tail=${JSON.stringify((escE2?.value || '').slice(-50))}`)

  await stopApp(app1)
  app1 = null

  // ── Launch 2: non-local provider (URL reaches the mock through IPv4-mapped loopback,
  //    but its parsed host is not loopback) with remote opt-in off => 0 requests. ──
  const savedSettings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  savedSettings.activeProvider = 'ollama'
  savedSettings.inlineSuggestionsEnabled = true
  savedSettings.inlineSuggestionsAllowRemote = false
  savedSettings.providers = (savedSettings.providers || []).map((provider) => (
    provider.id === 'ollama' ? { ...provider, baseUrl: nonLocalBaseUrl, model: 'mock-model' } : provider
  ))
  fs.writeFileSync(settingsFile, JSON.stringify(savedSettings, null, 2))

  const launched2 = await launchApp()
  app2 = launched2.app
  const page2 = launched2.page
  const runtimeSettings = await page2.evaluate(() => window.api.loadSettings())
  const activeProvider = runtimeSettings?.providers?.find((provider) => provider.id === runtimeSettings.activeProvider)
  assert('(f) setup: inline on, remote opt-in off, non-local provider URL',
    runtimeSettings?.inlineSuggestionsEnabled === true
      && runtimeSettings?.inlineSuggestionsAllowRemote === false
      && activeProvider?.baseUrl === nonLocalBaseUrl,
    `enabled=${runtimeSettings?.inlineSuggestionsEnabled} remote=${runtimeSettings?.inlineSuggestionsAllowRemote} baseUrl=${activeProvider?.baseUrl}`)

  await openMainFile(page2, 'demo.ts')
  await pollEditor(page2, 'Editor pane 1', 'demo.ts', (editor) => editor.hasCommitAction)
  const beforeF = mockRequests.length
  await focusEnd(page2, 'Editor pane 1', 'demo.ts')
  await page2.keyboard.press('Enter')
  await page2.keyboard.type('const blocked = ')
  await sleep(1800)
  const stateF = await currentEditor(page2, 'Editor pane 1', 'demo.ts')
  assert('(f) non-local provider with remote opt-in off sends 0 mock requests',
    mockRequests.length === beforeF,
    `requests=${mockRequests.length - beforeF} baseUrl=${activeProvider?.baseUrl}`)
  assert('(f) non-local provider with remote opt-in off shows no ghost text',
    !!stateF && !stateF.hasGhost,
    `ghost=${JSON.stringify(stateF?.ghost)} tail=${JSON.stringify((stateF?.value || '').slice(-40))}`)

  await stopApp(app2)
  app2 = null
} catch (error) {
  failed = true
  console.error(`ERROR  ${error instanceof Error ? error.message : String(error)}`)
} finally {
  await stopApp(app1)
  await stopApp(app2)
  await new Promise((resolve) => mockServer.close(resolve))
  try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* best effort */ }
}

const passed = results.filter((item) => item.ok).length
console.log(`\nInline ghost-text smoke: ${passed}/${results.length} passed (${stamp})`)
if (failed || passed !== results.length) process.exit(1)
