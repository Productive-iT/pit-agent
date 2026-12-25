/**
 * Local-only real-app check for side-by-side model compare (#91).
 * Not part of CI and not part of `npm run smoke`.
 *
 *   npm.cmd run build
 *   node scripts/smoke-model-compare.mjs
 *
 * Launches the built Electron app with an isolated profile and three fake
 * loopback SSE servers. No request leaves the machine and no hosted or paid
 * model is called.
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
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-model-compare-smoke-'))
const userData = path.join(tempRoot, 'user-data')
const workspace = path.join(tempRoot, 'workspace')
const conversationsDir = path.join(userData, 'conversations')
fs.mkdirSync(conversationsDir, { recursive: true })
fs.mkdirSync(workspace, { recursive: true })
fs.writeFileSync(path.join(workspace, 'README.md'), '# Model compare smoke workspace\n')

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

// ── Fake loopback SSE servers ────────────────────────────────────────────────
const serverState = { barrierPrompt: '', barrierReceived: 0, barrierStart: 0, barrierHit: false }

function startFakeServer(modelId) {
  const stats = { model: modelId, requests: [], active: 0, finished: 0 }
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && /\/models\/?$/.test(req.url || '')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: modelId }] }))
      return
    }
    if (req.method !== 'POST' || !/\/chat\/completions\/?$/.test(req.url || '')) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'not found' }))
      return
    }
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(raw) } catch { /* keep empty */ }
      const model = String(body.model || modelId)
      const messages = Array.isArray(body.messages) ? body.messages : []
      const lastUser = [...messages].reverse().find((message) => message.role === 'user')
      const prompt = String(lastUser?.content || '')
      const entry = { model, prompt, at: Date.now(), aborted: false, finished: false, chunks: 0 }
      stats.requests.push(entry)
      stats.active += 1
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
      const send = (text) => {
        if (res.writableEnded || res.destroyed) return
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`)
        entry.chunks += 1
      }
      const finish = () => {
        if (entry.finished || entry.aborted) return
        entry.finished = true
        stats.active -= 1
        stats.finished += 1
        if (!res.writableEnded) {
          res.write('data: [DONE]\n\n')
          res.end()
        }
      }
      let interval = null
      const onClosed = () => {
        if (entry.finished) return
        entry.aborted = true
        stats.active = Math.max(0, stats.active - 1)
        if (interval) clearInterval(interval)
      }
      req.on('aborted', onClosed)
      res.on('close', onClosed)

      const run = async () => {
        if (prompt.includes('PARALLEL')) {
          if (serverState.barrierPrompt !== prompt) {
            serverState.barrierPrompt = prompt
            serverState.barrierReceived = 0
            serverState.barrierStart = Date.now()
          }
          serverState.barrierReceived += 1
          const barrierDeadline = Date.now() + 4000
          while (serverState.barrierReceived < 3 && Date.now() < barrierDeadline) await sleep(25)
          serverState.barrierHit = serverState.barrierReceived >= 3
        }
        if (entry.aborted) return
        // PANESTOP: only alpha is slow so the other two can finish while alpha is stopped.
        if (prompt.includes('STOP') && (!prompt.includes('PANESTOP') || modelId === 'alpha-model')) {
          let count = 0
          interval = setInterval(() => {
            if (entry.aborted || entry.finished) { clearInterval(interval); return }
            count += 1
            send(`${model} slow part ${count} `)
            if (count >= 200) { clearInterval(interval); finish() }
          }, 150)
          send(`${model} slow part 0 `)
          return
        }
        const reply = `${model} reply complete`
        const parts = reply.split(' ')
        for (const part of parts) {
          if (entry.aborted) return
          send(`${part} `)
          await sleep(150)
        }
        if (entry.aborted) return
        finish()
      }
      void run()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve({ server, port: address.port, stats })
    })
  })
}

const fakeServers = await Promise.all([
  startFakeServer('alpha-model'),
  startFakeServer('beta-model'),
  startFakeServer('gamma-model'),
])
const [alphaServer, betaServer, gammaServer] = fakeServers
const allRequests = () => fakeServers.flatMap((item) => item.stats.requests)
const requestsForPrompt = (needle) => allRequests().filter((entry) => entry.prompt.includes(needle))

// ── App fixture ──────────────────────────────────────────────────────────────
const providerFixture = () => ([
  { id: 'ollama', name: 'Ollama (Local)', apiKey: 'ollama', baseUrl: `http://127.0.0.1:${alphaServer.port}/v1`, model: 'alpha-model', models: ['alpha-model'], freeTier: true },
  { id: 'lmstudio', name: 'LM Studio (Local)', apiKey: 'lm-studio', baseUrl: `http://127.0.0.1:${betaServer.port}/v1`, model: 'beta-model', models: ['beta-model'], freeTier: true },
  { id: 'llamacpp', name: 'llama.cpp Server', apiKey: 'llama-cpp', baseUrl: `http://127.0.0.1:${gammaServer.port}/v1`, model: 'gamma-model', models: ['gamma-model'], freeTier: true },
  // Non-loopback LAN-style address: classified remote, never contacted in this smoke.
  { id: 'custom_openai', name: 'Custom OpenAI-Compatible', apiKey: 'test-remote-key-not-used', baseUrl: 'http://192.0.2.10:11434/v1', model: 'remote-fake', models: ['remote-fake'] },
])

fs.writeFileSync(path.join(userData, 'recent-workspaces.json'), JSON.stringify({ version: 1, paths: [workspace] }, null, 2))
const settingsFile = path.join(userData, 'settings.json')
fs.writeFileSync(settingsFile, JSON.stringify({
  providers: providerFixture(),
  activeProvider: 'ollama',
  workspacePath: workspace,
  teamMode: 'off',
  memoryEnabled: false,
  autoVerifyFix: false,
  workspaceRulesEnabled: false,
}, null, 2))
const readSettings = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'))

const electronPath = createRequire(import.meta.url)('electron')
const env = Object.fromEntries(
  ['PATH', 'SystemRoot', 'WINDIR', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'USERPROFILE']
    .map((key) => [key, process.env[key]])
    .filter(([, value]) => value),
)
Object.assign(env, { VD_AGENT_DISABLE_ENV_IMPORT: '1', VD_AGENT_QA_DIALOGS: '1' })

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

const input = (page) => page.getByLabel('Chat message input', { exact: true })
const picker = (page) => page.getByTestId('compare-picker')
const panes = (page) => page.getByTestId('compare-panes')

async function openPicker(page, prompt) {
  await input(page).fill(prompt)
  await page.getByTestId('compare-button').click()
  await picker(page).waitFor({ state: 'visible', timeout: 8000 })
}
async function selectModels(page, labels) {
  for (const label of labels) {
    const box = picker(page).getByRole('checkbox', { name: `Compare with ${label}`, exact: true })
    if (!(await box.count())) {
      const available = await picker(page).evaluate((el) => [...el.querySelectorAll('input[type="checkbox"]')].map((input) => input.getAttribute('aria-label')))
      throw new Error(`Missing candidate ${label}; available=${JSON.stringify(available)}`)
    }
    await box.check()
  }
}
async function startCompare(page) {
  await picker(page).getByRole('button', { name: 'Compare', exact: true }).click()
  await panes(page).waitFor({ state: 'visible', timeout: 10_000 })
}
const paneStatuses = (page) => page.evaluate(() => [...document.querySelectorAll('[data-testid^="compare-pane-"]')]
  .map((el) => ({ model: el.getAttribute('data-model'), status: el.getAttribute('data-status'), text: el.textContent || '' })))
const paneTestIds = async (page) => page.evaluate(() => [...document.querySelectorAll('[data-testid^="compare-pane-"]')].map((el) => el.getAttribute('data-testid')))

try {
  // ── (a) Off by default: no Compare button until the setting is enabled ──
  let launched = await launchApp()
  app = launched.app
  let page = launched.page
  await input(page).waitFor({ state: 'visible', timeout: 15_000 })
  assert('(a) model compare is off by default: no Compare button', (await page.getByTestId('compare-button').count()) === 0)
  const fileBeforeToggle = readSettings()
  check('(a) the saved settings file keeps model compare off before the toggle', fileBeforeToggle.modelCompareEnabled !== true, `value=${JSON.stringify(fileBeforeToggle.modelCompareEnabled)}`)

  await page.getByRole('button', { name: 'Customize / Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Models', exact: true }).click()
  const compareToggle = page.getByRole('checkbox', { name: 'Model compare', exact: true })
  await compareToggle.waitFor({ state: 'visible', timeout: 10_000 })
  assert('(a) the Model compare setting starts unchecked', !(await compareToggle.isChecked()))
  await compareToggle.click()
  const enabledSaved = await waitFor('modelCompareEnabled saved', async () => readSettings().modelCompareEnabled === true, 8000)
  assert('(a) enabling the setting saves modelCompareEnabled=true', enabledSaved === true, `saved=${readSettings().modelCompareEnabled}`)
  // Let Chromium flush the profile keystore so the encrypted smoke provider key survives the restart.
  await waitFor('profile keystore flushed', async () => fs.existsSync(path.join(userData, 'Local State')), 10_000)
  await sleep(800)

  await stopApp(app)
  app = null
  launched = await launchApp()
  app = launched.app
  page = launched.page
  await input(page).waitFor({ state: 'visible', timeout: 15_000 })
  await page.getByTestId('compare-button').waitFor({ state: 'visible', timeout: 10000 })
  check('(a) after restart the Compare button is shown', (await page.getByTestId('compare-button').count()) === 1)
  const loadedDebug = await page.evaluate(() => window.api.loadSettings())
  check('(a) the remote fixture provider key survives restart', loadedDebug.providers.find((provider) => provider.id === 'custom_openai')?.hasKey === true)

  // ── (b) Three panes stream in parallel ──
  await openPicker(page, 'Compare smoke PARALLEL prompt')
  await selectModels(page, ['Ollama (Local) · alpha-model', 'LM Studio (Local) · beta-model', 'llama.cpp Server · gamma-model'])
  await startCompare(page)
  await waitFor('three panes', async () => (await paneTestIds(page)).length === 3, 8000)
  const streamingAll = await waitFor('all three panes streaming at once', async () => {
    const states = await paneStatuses(page)
    return states.length === 3 && states.every((pane) => pane.status === 'streaming' && /\S/.test(pane.text)) ? states : null
  }, 10_000, 50)
  assert('(b) three panes stream in parallel', !!streamingAll && serverState.barrierHit, `barrierHit=${serverState.barrierHit}`)
  const doneStates = await waitFor('all panes done', async () => {
    const states = await paneStatuses(page)
    return states.length === 3 && states.every((pane) => pane.status === 'done') ? states : null
  }, 10_000)
  const parallelRequests = requestsForPrompt('PARALLEL')
  assert('(b) each fake server received one request and all three finished', !!doneStates
    && parallelRequests.length === 3
    && parallelRequests.every((entry) => entry.finished && !entry.aborted)
    && new Set(parallelRequests.map((entry) => entry.model)).size === 3
    && parallelRequests.every((entry) => entry.model.startsWith(entry.model.split('-')[0])),
    `requests=${parallelRequests.map((entry) => entry.model).join(',')}`)
  assert('(b) panes show each model answer with latency and token metrics', !!doneStates
    && doneStates.every((pane) => pane.text.includes(`${pane.model} reply complete`))
    && doneStates.every((pane) => /First token:.*Total:/.test(pane.text))
    && doneStates.every((pane) => /Tokens: \d+ in \/ \d+ out/.test(pane.text)),
    doneStates ? doneStates.map((pane) => `${pane.model}:${pane.status}`).join(' ') : 'no panes')
  const startSpread = Math.max(...parallelRequests.map((entry) => entry.at)) - Math.min(...parallelRequests.map((entry) => entry.at))
  check('(b) the three provider requests started together (fan-out)', parallelRequests.length === 3 && startSpread < 1500, `spreadMs=${startSpread}`)
  await panes(page).getByRole('button', { name: 'Close', exact: true }).click()
  await panes(page).waitFor({ state: 'hidden', timeout: 8000 })

  // ── (c) Stop all aborts all servers' requests ──
  await openPicker(page, 'STOP compare prompt')
  await selectModels(page, ['Ollama (Local) · alpha-model', 'LM Studio (Local) · beta-model', 'llama.cpp Server · gamma-model'])
  await startCompare(page)
  const stopStreaming = await waitFor('stop run streaming', async () => {
    const states = await paneStatuses(page)
    return states.length === 3 && states.every((pane) => pane.status === 'streaming' && /\S/.test(pane.text)) ? states : null
  }, 10_000, 50)
  const stopRequestsBefore = requestsForPrompt('STOP')
  assert('(c) the slow compare is streaming on all three servers before stop', !!stopStreaming && stopRequestsBefore.length === 3,
    `requests=${stopRequestsBefore.length}`)
  await page.getByTestId('compare-stop-all').click()
  const abortedAll = await waitFor('all stop requests aborted', async () => {
    const entries = requestsForPrompt('STOP')
    return entries.length === 3 && entries.every((entry) => entry.aborted && !entry.finished) ? entries : null
  }, 8000)
  const stoppedStates = await waitFor('all panes stopped', async () => {
    const states = await paneStatuses(page)
    return states.length === 3 && states.every((pane) => pane.status === 'cancelled') ? states : null
  }, 8000)
  assert('(c) Stop all aborts all three servers\' requests', !!abortedAll && !!stoppedStates
    && (await page.getByTestId('compare-use-0').count()) === 1
    && stoppedStates.every((pane) => pane.text.includes('Stopped'))
    && stoppedStates.every((pane) => pane.text.includes('slow part')),
    `aborted=${requestsForPrompt('STOP').filter((entry) => entry.aborted).length}`)
  await panes(page).getByRole('button', { name: 'Close', exact: true }).click()
  await panes(page).waitFor({ state: 'hidden', timeout: 8000 })

  // ── (f) Per-pane Stop aborts exactly 1 of 3 requests; the other two finish ──
  await openPicker(page, 'PANESTOP compare prompt')
  await selectModels(page, ['Ollama (Local) · alpha-model', 'LM Studio (Local) · beta-model', 'llama.cpp Server · gamma-model'])
  await startCompare(page)
  const paneStopStreaming = await waitFor('pane stop run streaming', async () => {
    const states = await paneStatuses(page)
    const alpha = states.find((pane) => pane.model === 'alpha-model')
    const rest = states.filter((pane) => pane.model !== 'alpha-model')
    return states.length === 3 && alpha?.status === 'streaming' && /slow part/.test(alpha.text)
      && rest.every((pane) => pane.status === 'done' || pane.status === 'streaming') ? states : null
  }, 10_000, 50)
  const paneStopRequestsBefore = requestsForPrompt('PANESTOP')
  assert('(f) the alpha pane is slow-streaming before the per-pane Stop while all three servers have a request',
    !!paneStopStreaming && paneStopRequestsBefore.length === 3,
    `requests=${paneStopRequestsBefore.length}`)
  await page.getByRole('button', { name: 'Stop alpha-model', exact: true }).click()
  const oneAborted = await waitFor('one pane request aborted, two finished', async () => {
    const entries = requestsForPrompt('PANESTOP')
    if (entries.length !== 3) return null
    const alpha = entries.filter((entry) => entry.model === 'alpha-model')
    const rest = entries.filter((entry) => entry.model !== 'alpha-model')
    return alpha.length === 1 && alpha[0].aborted && !alpha[0].finished
      && rest.every((entry) => entry.finished && !entry.aborted) ? entries : null
  }, 10_000)
  const paneStopStates = await waitFor('alpha stopped, beta and gamma done', async () => {
    const states = await paneStatuses(page)
    if (states.length !== 3) return null
    const alpha = states.find((pane) => pane.model === 'alpha-model')
    const rest = states.filter((pane) => pane.model !== 'alpha-model')
    return alpha?.status === 'cancelled' && rest.every((pane) => pane.status === 'done') ? states : null
  }, 10_000)
  assert('(f) per-pane Stop aborts exactly 1 of 3 server requests and the other two finish',
    !!oneAborted && !!paneStopStates
      && oneAborted.filter((entry) => entry.aborted && entry.model === 'alpha-model').length === 1
      && (await page.getByTestId('compare-use-0').count()) === 1,
    `aborted=${oneAborted ? oneAborted.filter((entry) => entry.aborted).map((entry) => entry.model).join(',') : 'none'}`)
  const alphaPaneText = (paneStopStates || []).find((pane) => pane.model === 'alpha-model')?.text || ''
  check('(f) stopped pane shows Stopped with partial text and hides its Stop button',
    /Stopped/.test(alphaPaneText) && /slow part/.test(alphaPaneText)
      && (await page.getByRole('button', { name: 'Stop alpha-model', exact: true }).count()) === 0,
    alphaPaneText.replace(/\s+/g, ' ').slice(0, 110))
  await panes(page).getByRole('button', { name: 'Close', exact: true }).click()
  await panes(page).waitFor({ state: 'hidden', timeout: 8000 })

  // ── (d) A remote model triggers the confirm dialog; Cancel sends 0 requests ──
  const totalBeforeRemote = allRequests().length
  await openPicker(page, 'Remote compare prompt')
  await selectModels(page, ['Ollama (Local) · alpha-model', 'Custom OpenAI-Compatible · remote-fake'])
  await picker(page).getByRole('button', { name: 'Compare', exact: true }).click()
  const confirm = page.getByTestId('compare-confirm')
  await confirm.waitFor({ state: 'visible', timeout: 8000 })
  const confirmText = await confirm.innerText()
  assert('(d) a remote model triggers the confirm dialog with its name and estimated cost', /Custom OpenAI-Compatible · remote-fake/.test(confirmText) && /unknown|\$/.test(confirmText),
    confirmText.replace(/\s+/g, ' ').slice(0, 180))
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
  await confirm.waitFor({ state: 'hidden', timeout: 8000 })
  await sleep(900)
  assert('(d) Cancel sends 0 requests', allRequests().length === totalBeforeRemote
    && (await panes(page).count()) === 0
    && (await picker(page).count()) === 1,
    `newRequests=${allRequests().length - totalBeforeRemote}`)
  await picker(page).getByRole('button', { name: 'Cancel', exact: true }).click()
  await picker(page).waitFor({ state: 'hidden', timeout: 8000 })

  // ── (e) Use this persists the winner after restart ──
  await openPicker(page, 'Winner prompt compare')
  await selectModels(page, ['Ollama (Local) · alpha-model', 'LM Studio (Local) · beta-model'])
  await startCompare(page)
  const winnerReady = await waitFor('two done panes', async () => {
    const states = await paneStatuses(page)
    return states.length === 2 && states.every((pane) => pane.status === 'done') ? states : null
  }, 10_000)
  assert('(e) both local panes finished before choosing a winner', !!winnerReady, winnerReady ? winnerReady.map((pane) => `${pane.model}:${pane.status}`).join(' ') : 'none')
  await page.getByTestId('compare-use-1').click()
  await panes(page).waitFor({ state: 'hidden', timeout: 8000 })
  const record = page.getByTestId('compared-record')
  await record.waitFor({ state: 'visible', timeout: 10_000 })
  const recordText = await record.innerText()
  const recordTag = await record.evaluate((element) => element.tagName)
  const settingsAfterWinner = await waitFor('settings switched to winner', async () => {
    const saved = readSettings()
    return saved.activeProvider === 'lmstudio' && saved.providers.find((provider) => provider.id === 'lmstudio')?.model === 'beta-model' ? saved : null
  }, 8000)
  const conversationFiles = fs.readdirSync(conversationsDir).filter((name) => name.endsWith('.json'))
  const savedConversation = conversationFiles.map((name) => JSON.parse(fs.readFileSync(path.join(conversationsDir, name), 'utf8')))
    .find((conversation) => Array.isArray(conversation.messages) && conversation.messages.some((message) => message.compared))
  const savedAssistant = savedConversation?.messages.find((message) => message.compared)
  const savedCompared = Array.isArray(savedAssistant?.compared) ? savedAssistant.compared : []
  const winnerReply = savedCompared.find((reply) => reply.winner)
  const loserReply = savedCompared.find((reply) => !reply.winner)
  assert('(e) Use this appends prompt and winner, saves the compared record, and switches the chat model',
    !!settingsAfterWinner
      && !!savedAssistant
      && String(savedAssistant.content).trim() === 'beta-model reply complete'
      && savedCompared.length === 2
      && winnerReply?.providerId === 'lmstudio'
      && String(winnerReply?.content).trim() === 'beta-model reply complete'
      && String(loserReply?.content).trim() === 'alpha-model reply complete'
      && savedConversation.messages.some((message) => message.role === 'user' && message.content.includes('Winner prompt compare'))
      && recordText.includes('Compared 2 models · used LM Studio (Local) · beta-model')
      && recordTag === 'DETAILS',
    `active=${readSettings().activeProvider} compared=${savedCompared.length} tag=${recordTag} record=${recordText.replace(/\s+/g, ' ').slice(0, 160)}`)

  await stopApp(app)
  app = null
  launched = await launchApp()
  app = launched.app
  page = launched.page
  await input(page).waitFor({ state: 'visible', timeout: 15_000 })
  const recordAfterRestart = await waitFor('compared record after restart', async () => {
    const element = page.getByTestId('compared-record').first()
    return (await element.count())
      ? element.evaluate((el) => ({ text: el.textContent || '', open: el.hasAttribute('open'), tag: el.tagName }))
      : null
  }, 10_000)
  const toolbarAfterRestart = await page.locator('.vd-composer-toolbar').innerText()
  assert('(e) winner and compared record persist after restart',
    !!recordAfterRestart
      && recordAfterRestart.tag === 'DETAILS'
      && !recordAfterRestart.open
      && recordAfterRestart.text.includes('Compared 2 models · used LM Studio (Local) · beta-model')
      && recordAfterRestart.text.includes('beta-model reply complete')
      && recordAfterRestart.text.includes('alpha-model reply complete')
      && readSettings().activeProvider === 'lmstudio'
      && readSettings().providers.find((provider) => provider.id === 'lmstudio')?.model === 'beta-model'
      && toolbarAfterRestart.includes('LM Studio'),
    `provider=${readSettings().activeProvider} toolbarHasWinner=${toolbarAfterRestart.includes('LM Studio')} record=${String(recordAfterRestart?.text || '').replace(/\s+/g, ' ').slice(0, 240)}`)
} catch (error) {
  failed = true
  console.error(`ERROR  ${error instanceof Error ? error.message : String(error)}`)
} finally {
  await stopApp(app)
  for (const item of fakeServers) { try { item.server.close() } catch { /* best effort */ } }
  try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* best effort */ }
}

const passed = results.filter((item) => item.ok).length
console.log(`\nModel compare smoke: ${passed}/${results.length} passed (${stamp})`)
if (failed || passed !== results.length) process.exit(1)
