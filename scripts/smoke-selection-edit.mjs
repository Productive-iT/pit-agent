/**
 * Local-only real-app check for Ctrl+K selection edit with diff preview (#87).
 * Not part of CI and not part of `npm run smoke`.
 *
 *   npm.cmd run build
 *   node scripts/smoke-selection-edit.mjs
 *
 * Launches the built Electron app with an isolated profile, a temp workspace
 * (demo.ts) and a fake loopback OpenAI-compatible server on 127.0.0.1 only.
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
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-selection-smoke-'))
const userData = path.join(tempRoot, 'user-data')
const workspace = path.join(tempRoot, 'workspace')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(workspace, { recursive: true })
const ORIGINAL = 'const a = 1\nconst b = 2\nconst c = 3'
fs.writeFileSync(path.join(workspace, 'demo.ts'), ORIGINAL)
fs.writeFileSync(path.join(workspace, '.env'), 'SECRET_KEY=demo\n')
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
function sectionFromPrompt(content, tag) {
  const match = new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(content || '')
  return match ? match[1] : ''
}

const mockRequests = []
let mockAborted = 0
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
    const content = inlineUserContent(body)
    const instruction = sectionFromPrompt(content, 'INSTRUCTION')
    const selection = sectionFromPrompt(content, 'SELECTION')
    mockRequests.push({ at: Date.now(), instruction, selection, path: req.url, body })
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache')
    res.flushHeaders?.()
    const sendChunk = (token) => {
      res.write(`data: ${JSON.stringify({ id: 'mock-selection', choices: [{ index: 0, delta: { content: token }, finish_reason: null }] })}\n\n`)
    }
    if (/slow/.test(instruction)) {
      sendChunk('const slow = 1\n')
      res.on('close', () => { if (!res.writableEnded) mockAborted += 1 })
      const timer = setTimeout(() => {
        try { res.write('data: [DONE]\n\n'); res.end() } catch { /* closed */ }
      }, 30_000)
      timer.unref?.()
      return
    }
    const chunks = selection.includes('const a = 1')
      ? ['const alpha = 1\n', 'const b = 2\n', 'const gamma = 3']
      : ['const edited = 1']
    let index = 0
    const timer = setInterval(() => {
      if (index < chunks.length) {
        sendChunk(chunks[index++])
        return
      }
      clearInterval(timer)
      res.write('data: [DONE]\n\n')
      res.end()
    }, 250)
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
  return page.evaluate((_label) => {
    const monaco = window.__VD_MONACO
    if (!monaco?.editor?.getEditors) return { ready: false, editors: [] }
    const editors = monaco.editor.getEditors().map((editor) => {
      const dom = editor.getDomNode()
      const model = editor.getModel()
      const paneEl = dom?.closest?.('.vd-editor-pane')
      const pane = paneEl?.getAttribute('aria-label') || ''
      return {
        pane,
        uri: model?.uri?.toString?.() || '',
        language: model?.getLanguageId?.() || '',
        value: model?.getValue?.() || '',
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
async function currentEditor(page, paneLabel, uriPart) {
  return pickEditor(await editorSnapshot(page, paneLabel), paneLabel, uriPart)
}
async function pollEditor(page, paneLabel, uriPart, predicate, timeoutMs = 15_000) {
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
async function selectLines(page, paneLabel, uriPart, range) {
  const result = await page.evaluate(({ label, part, r }) => {
    const monaco = window.__VD_MONACO
    if (!monaco?.editor?.getEditors) return { ok: false, reason: 'no monaco' }
    const target = monaco.editor.getEditors().find((editor) => {
      const pane = editor.getDomNode()?.closest?.('.vd-editor-pane')?.getAttribute('aria-label') || ''
      const uri = editor.getModel()?.uri?.toString?.() || ''
      return (!label || pane === label) && (!part || uri.includes(part))
    })
    if (!target) return { ok: false, reason: 'no matching editor' }
    target.setSelection(r)
    target.revealLineInCenter?.(r.startLineNumber)
    target.focus()
    return { ok: true }
  }, { label: paneLabel, part: uriPart, r: range })
  if (!result.ok) throw new Error(`selectLines failed: ${JSON.stringify(result)}`)
  await sleep(120)
}
async function focusEditor(page, paneLabel, uriPart) {
  const result = await page.evaluate(({ label, part }) => {
    const monaco = window.__VD_MONACO
    if (!monaco?.editor?.getEditors) return { ok: false }
    const target = monaco.editor.getEditors().find((editor) => {
      const pane = editor.getDomNode()?.closest?.('.vd-editor-pane')?.getAttribute('aria-label') || ''
      const uri = editor.getModel()?.uri?.toString?.() || ''
      return (!label || pane === label) && (!part || uri.includes(part))
    })
    if (!target) return { ok: false }
    target.focus()
    return { ok: true }
  }, { label: paneLabel, part: uriPart })
  if (!result.ok) throw new Error('focusEditor failed')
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
async function waitForButtonCount(scope, name, count, timeoutMs = 10_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const current = await scope.getByRole('button', { name, exact: true }).count().catch(() => -1)
    if (current === count) return true
    await sleep(60)
  }
  return false
}
async function waitForHidden(locator, timeoutMs = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (!(await locator.isVisible().catch(() => false))) return true
    await sleep(60)
  }
  return false
}

const SELECT_ALL = { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 12 }
let app1 = null
let app2 = null
let failed = false

try {
  // ── Launch 1: defaults, routing, enable, stream + hunk decisions, undo, cancel, pane 2 ──
  writeInitialSettings()
  const launched = await launchApp()
  app1 = launched.app
  const page = launched.page

  const initialSettings = await page.evaluate(() => window.api.loadSettings())
  check('(prep) stored defaults: selection edit and remote opt-in are off',
    initialSettings?.selectionEditEnabled === false && initialSettings?.selectionEditAllowRemote === false,
    `enabled=${initialSettings?.selectionEditEnabled} remote=${initialSettings?.selectionEditAllowRemote}`)

  await openMainFile(page, 'demo.ts')
  await pollEditor(page, 'Editor pane 1', 'demo.ts', (editor) => editor.value.includes('const a = 1'))
  const barMain = page.locator('[data-testid="selection-edit-bar"]')
  const paletteDialog = page.locator('[role="dialog"][aria-label="Command palette"]')

  // (a) Defaults: Ctrl+K in the editor opens the command palette, sends 0 requests, no bar.
  const beforeA = mockRequests.length
  await selectLines(page, 'Editor pane 1', 'demo.ts', SELECT_ALL)
  await page.keyboard.press('Control+k')
  await paletteDialog.waitFor({ state: 'visible', timeout: 8000 })
  assert('(a) defaults: Ctrl+K in the editor opens the command palette',
    await paletteDialog.isVisible() && (await barMain.count()) === 0,
    `palette=${await paletteDialog.isVisible()} bars=${await barMain.count()}`)
  assert('(a) defaults: Ctrl+K in the editor sends 0 mock requests', mockRequests.length === beforeA, `requests=${mockRequests.length - beforeA}`)
  await page.keyboard.press('Escape')
  await waitForHidden(paletteDialog)

  // (g) Ctrl+K outside the editor still opens the palette.
  await page.evaluate(() => { const active = document.activeElement; if (active && typeof active.blur === 'function') active.blur() })
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {})
  await page.keyboard.press('Control+k')
  await paletteDialog.waitFor({ state: 'visible', timeout: 8000 })
  assert('(g) Ctrl+K outside the editor opens the palette',
    await paletteDialog.isVisible() && (await barMain.count()) === 0,
    `palette=${await paletteDialog.isVisible()} bars=${await barMain.count()}`)
  await page.keyboard.press('Escape')
  await waitForHidden(paletteDialog)

  // Enable Edit selection with AI from the Settings UI. Remote stays off.
  await page.getByRole('button', { name: 'Customize / Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Context & Rules', exact: true }).click()
  const editToggle = page.getByRole('checkbox', { name: 'Edit selection with AI', exact: true })
  const remoteToggle = page.getByRole('checkbox', { name: 'Allow non-local selection edit providers', exact: true })
  await editToggle.waitFor({ state: 'visible', timeout: 15_000 })
  check('(prep) UI defaults: both selection edit toggles are unchecked',
    !(await editToggle.isChecked()) && !(await remoteToggle.isChecked()))
  await editToggle.click()
  const savedAfterToggle = await waitForSettings(page, (settings) => settings?.selectionEditEnabled === true)
  await page.waitForFunction(() => document.querySelector('input[aria-label="Edit selection with AI"]')?.checked === true, undefined, { timeout: 8000 }).catch(() => {})
  assert('(prep) Edit selection with AI toggle saves on; remote opt-in stays off',
    savedAfterToggle?.selectionEditEnabled === true && savedAfterToggle?.selectionEditAllowRemote === false,
    `enabled=${savedAfterToggle?.selectionEditEnabled} remote=${savedAfterToggle?.selectionEditAllowRemote}`)
  await page.locator('.pit-settings-back').click()
  await openMainFile(page, 'demo.ts')
  await pollEditor(page, 'Editor pane 1', 'demo.ts', (editor) => editor.value.includes('const a = 1'))

  // (b) Enabled: bar opens, diff streams, accept one hunk and reject one.
  const beforeB = mockRequests.length
  await selectLines(page, 'Editor pane 1', 'demo.ts', SELECT_ALL)
  await page.keyboard.press('Control+k')
  await barMain.waitFor({ state: 'visible', timeout: 8000 })
  const barHeaderB = await barMain.innerText()
  assert('(b) enabled: Ctrl+K in the editor opens the selection edit bar', barHeaderB.includes('Edit selection (lines 1-3)'), `bar=${JSON.stringify(barHeaderB.slice(0, 80))}`)
  await barMain.getByLabel('Selection edit instruction').fill('rename a and c')
  await page.keyboard.press('Enter')

  let sawStreaming = false
  const streamStart = Date.now()
  while (Date.now() - streamStart < 8000) {
    const text = await barMain.innerText().catch(() => '')
    const acceptCount = await barMain.getByRole('button', { name: 'Accept hunk', exact: true }).count().catch(() => 0)
    if (text.includes('Generating diff...') || (text.includes('const alpha = 1') && acceptCount < 2)) {
      sawStreaming = true
      break
    }
    if (acceptCount === 2) break
    await sleep(40)
  }
  const twoHunks = await waitForButtonCount(barMain, 'Accept hunk', 2, 10_000)
  const diffTextB = await barMain.locator('[data-testid="selection-edit-diff"]').innerText()
  assert('(b) diff streams into the preview with two hunks', sawStreaming && twoHunks, `streamed=${sawStreaming} twoHunks=${twoHunks} diff=${JSON.stringify(diffTextB.slice(0, 120))}`)
  const requestsB = mockRequests.slice(beforeB)
  const promptB = JSON.stringify(requestsB[0]?.body?.messages || [])
  assert('(b) one streamed request with basename only and instruction',
    requestsB.length === 1 && requestsB[0].body.stream === true && requestsB[0].instruction === 'rename a and c'
      && promptB.includes('File: demo.ts') && !promptB.includes(workspace),
    `requests=${requestsB.length} stream=${requestsB[0]?.body?.stream} instruction=${JSON.stringify(requestsB[0]?.instruction)} basename=${promptB.includes('File: demo.ts')}`)

  await barMain.getByRole('button', { name: 'Accept hunk', exact: true }).first().click()
  const oneLeft = await waitForButtonCount(barMain, 'Reject hunk', 1, 5000)
  await barMain.getByRole('button', { name: 'Reject hunk', exact: true }).first().click()
  await waitForHidden(barMain)
  const expectedB = 'const alpha = 1\nconst b = 2\nconst c = 3'
  const afterB = await pollEditor(page, 'Editor pane 1', 'demo.ts', (editor) => editor.value === expectedB, 8000)
  assert('(b) accept one hunk + reject one hunk gives the expected result', oneLeft && afterB.value === expectedB, `value=${JSON.stringify(afterB.value)}`)

  // (c) Ctrl+Z restores the original text in one step.
  await focusEditor(page, 'Editor pane 1', 'demo.ts')
  await page.keyboard.press('Control+z')
  const afterUndo = await pollEditor(page, 'Editor pane 1', 'demo.ts', (editor) => editor.value === ORIGINAL, 8000)
  assert('(c) Ctrl+Z restores the original text', afterUndo.value === ORIGINAL, `value=${JSON.stringify(afterUndo.value)}`)

  // (d) Esc mid-stream cancels the request and changes nothing.
  const beforeD = mockRequests.length
  const abortedBeforeD = mockAborted
  await selectLines(page, 'Editor pane 1', 'demo.ts', SELECT_ALL)
  await page.keyboard.press('Control+k')
  await barMain.waitFor({ state: 'visible', timeout: 8000 })
  await barMain.getByLabel('Selection edit instruction').fill('slow edit')
  await page.keyboard.press('Enter')
  let sawSlow = false
  const slowStart = Date.now()
  while (Date.now() - slowStart < 8000) {
    const text = await barMain.innerText().catch(() => '')
    if (text.includes('const slow = 1') || text.includes('Generating diff...')) {
      sawSlow = true
      if (text.includes('const slow = 1')) break
    }
    await sleep(50)
  }
  await page.keyboard.press('Escape')
  await waitForHidden(barMain)
  const abortDeadline = Date.now() + 4000
  while (Date.now() < abortDeadline && mockAborted === abortedBeforeD) await sleep(80)
  const afterD = await currentEditor(page, 'Editor pane 1', 'demo.ts')
  assert('(d) Esc mid-stream cancels the request and leaves the text unchanged',
    sawSlow && mockRequests.length === beforeD + 1 && mockAborted > abortedBeforeD && afterD?.value === ORIGINAL,
    `streamed=${sawSlow} requests=${mockRequests.length - beforeD} aborted=${mockAborted - abortedBeforeD} value=${JSON.stringify(afterD?.value)}`)

  // (e) Pane 2 in the Code window: bar opens in pane 2, diff streams, Accept all applies.
  const newWindowPromise = app1.waitForEvent('window', { timeout: 30_000 })
  await page.evaluate(() => window.api.openIdeWindow())
  const ide = await newWindowPromise
  await ide.bringToFront().catch(() => {})
  await ide.waitForLoadState('domcontentloaded')
  await ide.locator('[aria-label="Code workspace"]').waitFor({ state: 'visible', timeout: 30_000 })
  await ide.locator('[role="treeitem"][aria-label="demo.ts"]').waitFor({ state: 'visible', timeout: 20_000 })
  const idePane1Before = await currentEditor(ide, 'Editor pane 1', 'demo.ts').catch(() => null)
  if (!idePane1Before) await ide.locator('[role="treeitem"][aria-label="demo.ts"]').click()
  await pollEditor(ide, 'Editor pane 1', 'demo.ts', (editor) => editor.value === ORIGINAL, 20_000)
  await ide.getByRole('menuitem', { name: 'View', exact: true }).click()
  await ide.getByRole('menuitem', { name: 'Split Right', exact: true }).click()
  await pollEditor(ide, 'Editor pane 2', 'demo.ts', (editor) => editor.value === ORIGINAL, 15_000)

  const beforeE = mockRequests.length
  await selectLines(ide, 'Editor pane 2', 'demo.ts', SELECT_ALL)
  await ide.keyboard.press('Control+k')
  const ideBar = ide.locator('[aria-label="Editor pane 2"] [data-testid="selection-edit-bar"]')
  await ideBar.waitFor({ state: 'visible', timeout: 8000 })
  await ideBar.getByLabel('Selection edit instruction').fill('rename a and c')
  await ide.keyboard.press('Enter')
  const twoHunksE = await waitForButtonCount(ideBar, 'Accept hunk', 2, 12_000)
  await ideBar.getByRole('button', { name: 'Accept all', exact: true }).click()
  await waitForHidden(ideBar)
  const expectedE = 'const alpha = 1\nconst b = 2\nconst gamma = 3'
  const afterE2 = await pollEditor(ide, 'Editor pane 2', 'demo.ts', (editor) => editor.value === expectedE, 8000)
  const afterE1 = await pollEditor(ide, 'Editor pane 1', 'demo.ts', (editor) => editor.value === expectedE, 8000)
  assert('(e) pane 2: bar opens in pane 2, diff streams, Accept all applies',
    twoHunksE && mockRequests.length === beforeE + 1 && afterE2.value === expectedE && afterE1.value === expectedE,
    `hunks=${twoHunksE} requests=${mockRequests.length - beforeE} pane2=${JSON.stringify(afterE2.value)}`)

  await stopApp(app1)
  app1 = null

  // ── Launch 2: non-local provider URL (reaches the mock through IPv4-mapped loopback,
  //    but its parsed host is not loopback) with the remote opt-in off => 0 requests. ──
  const savedSettings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  savedSettings.activeProvider = 'ollama'
  savedSettings.selectionEditEnabled = true
  savedSettings.selectionEditAllowRemote = false
  savedSettings.providers = (savedSettings.providers || []).map((provider) => (
    provider.id === 'ollama' ? { ...provider, baseUrl: nonLocalBaseUrl, model: 'mock-model' } : provider
  ))
  fs.writeFileSync(settingsFile, JSON.stringify(savedSettings, null, 2))

  const launched2 = await launchApp()
  app2 = launched2.app
  const page2 = launched2.page
  const runtimeSettings = await page2.evaluate(() => window.api.loadSettings())
  const activeProvider = runtimeSettings?.providers?.find((provider) => provider.id === runtimeSettings.activeProvider)
  assert('(f) setup: selection edit on, remote opt-in off, non-local provider URL',
    runtimeSettings?.selectionEditEnabled === true
      && runtimeSettings?.selectionEditAllowRemote === false
      && activeProvider?.baseUrl === nonLocalBaseUrl,
    `enabled=${runtimeSettings?.selectionEditEnabled} remote=${runtimeSettings?.selectionEditAllowRemote} baseUrl=${activeProvider?.baseUrl}`)

  await openMainFile(page2, 'demo.ts')
  await pollEditor(page2, 'Editor pane 1', 'demo.ts', (editor) => editor.value === ORIGINAL)
  const beforeF = mockRequests.length
  await selectLines(page2, 'Editor pane 1', 'demo.ts', SELECT_ALL)
  await page2.keyboard.press('Control+k')
  const bar2 = page2.locator('[data-testid="selection-edit-bar"]')
  await bar2.waitFor({ state: 'visible', timeout: 8000 })
  await bar2.getByLabel('Selection edit instruction').fill('blocked edit')
  await page2.keyboard.press('Enter')
  await bar2.getByRole('alert').waitFor({ state: 'visible', timeout: 8000 })
  const alertF = await bar2.getByRole('alert').innerText()
  await sleep(500)
  const stateF = await currentEditor(page2, 'Editor pane 1', 'demo.ts')
  assert('(f) non-local provider with remote opt-in off sends 0 mock requests',
    mockRequests.length === beforeF && alertF.includes('Remote providers are off') && stateF?.value === ORIGINAL,
    `requests=${mockRequests.length - beforeF} alert=${JSON.stringify(alertF.slice(0, 80))} value=${JSON.stringify(stateF?.value)}`)
  await page2.keyboard.press('Escape')
  await waitForHidden(bar2)

  // (h) Excluded file (.env). The file tree hides dotfiles, so open it through the QA
  //     shared-state hook. Ctrl+K sends 0 requests and the bar leaves streaming (no hang).
  const envPath = path.join(workspace, '.env')
  const envOpened = await page2.evaluate((p) => window.api.qaSetDirtyState(p, 'SECRET_KEY=demo\n'), envPath)
  assert('(h) setup: .env opens in the editor', envOpened?.success === true, `success=${envOpened?.success}`)
  await pollEditor(page2, 'Editor pane 1', '.env', (editor) => editor.value.includes('SECRET_KEY'), 10_000)
  const beforeH = mockRequests.length
  await selectLines(page2, 'Editor pane 1', '.env', { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 16 })
  await page2.keyboard.press('Control+k')
  const barH = page2.locator('[aria-label="Editor pane 1"] [data-testid="selection-edit-bar"]')
  await barH.waitFor({ state: 'visible', timeout: 8000 })
  await barH.getByLabel('Selection edit instruction').fill('rename secret')
  await page2.keyboard.press('Enter')
  let hLeftStreaming = false
  let hBarText = ''
  const hDeadline = Date.now() + 5000
  while (Date.now() < hDeadline) {
    const visible = await barH.isVisible().catch(() => false)
    if (!visible) { hLeftStreaming = true; hBarText = 'bar closed'; break }
    const text = await barH.innerText().catch(() => '')
    if (!text.includes('Generating diff...')) { hLeftStreaming = true; hBarText = text; break }
    await sleep(50)
  }
  const afterH = await currentEditor(page2, 'Editor pane 1', '.env')
  assert('(h) excluded .env file: Ctrl+K sends 0 requests and the bar does not hang',
    hLeftStreaming && mockRequests.length === beforeH && afterH?.value.includes('SECRET_KEY') === true,
    `leftStreaming=${hLeftStreaming} requests=${mockRequests.length - beforeH} bar=${JSON.stringify(hBarText.slice(0, 100))}`)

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
console.log(`\nSelection edit smoke: ${passed}/${results.length} passed (${stamp})`)
if (failed || passed !== results.length) process.exit(1)
