/**
 * Local-only real-app check for the opt-in local semantic codebase index (#88).
 * Not part of CI and not part of `npm run smoke`.
 *
 *   npm.cmd run build
 *   node scripts/smoke-semantic-index.mjs
 *
 * Launches the built Electron app with an isolated profile, a temp fixture workspace,
 * and a deterministic local QA embedder (VD_AGENT_QA_EMBEDDER=hash). No network calls.
 */
import { execSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-semantic-smoke-'))
const userData = path.join(tempRoot, 'user-data')
const workspace = path.join(tempRoot, 'workspace')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(path.join(workspace, 'src'), { recursive: true })
fs.mkdirSync(path.join(workspace, 'node_modules', 'pkg'), { recursive: true })
fs.mkdirSync(path.join(workspace, 'dist'), { recursive: true })
fs.mkdirSync(path.join(workspace, '.ssh'), { recursive: true })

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
fs.writeFileSync(path.join(workspace, 'src', 'search.ts'), SEARCH_SOURCE)
fs.writeFileSync(path.join(workspace, 'src', 'math.ts'), MATH_SOURCE)
fs.writeFileSync(path.join(workspace, 'src', 'extra.ts'), 'export const removableHelper = () => "temporary helper"\n')
fs.writeFileSync(path.join(workspace, 'README.md'), '# Fixture project\n\nLocal semantic index fixture workspace.\n')
fs.writeFileSync(path.join(workspace, '.gitignore'), 'ignored.txt\n')
fs.writeFileSync(path.join(workspace, 'ignored.txt'), 'binary search algorithm ignored by gitignore\n')
fs.writeFileSync(path.join(workspace, '.env'), 'SECRET_TOKEN=must_never_index\n')
fs.writeFileSync(path.join(workspace, '.ssh', 'config'), 'Host demo\n')
fs.writeFileSync(path.join(workspace, 'server.key'), 'PRIVATE KEY\n')
fs.writeFileSync(path.join(workspace, 'credential-notes.txt'), 'password=demo\n')
fs.writeFileSync(path.join(workspace, 'node_modules', 'pkg', 'index.js'), 'binary search inside node_modules\n')
fs.writeFileSync(path.join(workspace, 'dist', 'out.js'), 'binary search inside dist\n')
fs.writeFileSync(path.join(workspace, 'package-lock.json'), JSON.stringify({ name: 'fixture', lockfileVersion: 3 }) + '\n')
fs.writeFileSync(path.join(userData, 'recent-workspaces.json'), JSON.stringify({ version: 1, paths: [workspace] }, null, 2))

const settingsFile = path.join(userData, 'settings.json')
function writeInitialSettings() {
  const settings = {
    providers: [{
      id: 'ollama',
      name: 'Ollama (Local)',
      apiKey: 'ollama',
      baseUrl: 'http://127.0.0.1:9/v1',
      model: 'mock-model',
      freeTier: true,
    }],
    activeProvider: 'ollama',
    workspacePath: workspace,
  }
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2))
}
writeInitialSettings()

const rootKey = path.resolve(workspace).replace(/\\/g, '/')
const storeHash = crypto.createHash('sha256').update(process.platform === 'win32' ? rootKey.toLowerCase() : rootKey).digest('hex')
const storeDir = path.join(userData, 'semantic-index', storeHash)
const manifestPath = path.join(storeDir, 'manifest.json')
const readManifest = () => JSON.parse(fs.readFileSync(manifestPath, 'utf8'))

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

  // ── (a) Default off: nothing runs and nothing is written to userData ──
  const initial = await page.evaluate(() => window.api.loadSettings())
  assert('(a) defaults: semantic index is off with a 200 MB cap',
    initial?.semanticIndexEnabled === false && initial?.semanticIndexMaxMb === 200,
    `enabled=${initial?.semanticIndexEnabled} maxMb=${initial?.semanticIndexMaxMb}`)
  const offStatus = await page.evaluate(() => window.api.semanticIndexStatus())
  assert('(a) status is off when disabled', offStatus?.state === 'off', `state=${offStatus?.state}`)
  const refusedRebuild = await page.evaluate(() => window.api.semanticIndexRebuild())
  const refusedQuery = await page.evaluate(() => window.api.semanticIndexQuery('binary search sorted array', 8))
  await sleep(500)
  assert('(a) rebuild and query are refused while off and nothing is written to userData',
    refusedRebuild?.ok === false && String(refusedRebuild?.error || '').includes('disabled')
      && refusedQuery?.ok === false && String(refusedQuery?.error || '').includes('disabled')
      && !fs.existsSync(path.join(userData, 'semantic-index')),
    `rebuild=${JSON.stringify(refusedRebuild)?.slice(0, 80)} query=${JSON.stringify(refusedQuery)?.slice(0, 80)} exists=${fs.existsSync(path.join(userData, 'semantic-index'))}`)

  // Enable from the Settings UI and collect live status events.
  await page.evaluate(() => {
    window.__semanticEvents = []
    window.api.onSemanticIndexStatus((status) => { window.__semanticEvents.push(status) })
  })
  await page.getByRole('button', { name: 'Customize / Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Context & Rules', exact: true }).click()
  const toggle = page.getByRole('checkbox', { name: 'Semantic codebase index', exact: true })
  const statusLine = page.getByTestId('semantic-index-status')
  await toggle.waitFor({ state: 'visible', timeout: 15_000 })
  await statusLine.waitFor({ state: 'visible', timeout: 10_000 })
  check('(a) UI defaults: semantic index toggle is unchecked and status shows Off',
    !(await toggle.isChecked()) && (await statusLine.innerText()).trim() === 'Off',
    `checked=${await toggle.isChecked()} status=${JSON.stringify((await statusLine.innerText()).trim())}`)
  const clearButtonOff = page.getByRole('button', { name: 'Clear index', exact: true })
  check('(a) Clear index stays usable while the semantic index toggle is off', await clearButtonOff.isEnabled(), `enabled=${await clearButtonOff.isEnabled()}`)
  await toggle.click()
  const savedSettings = await waitFor('settings saved', async () => {
    const value = await page.evaluate(() => window.api.loadSettings())
    return value?.semanticIndexEnabled === true ? value : null
  }, 8000)
  assert('(a) enabling the toggle saves semanticIndexEnabled=true', savedSettings?.semanticIndexEnabled === true, `enabled=${savedSettings?.semanticIndexEnabled}`)

  // ── (b) Enable -> ready, query finds the right file ──
  const readyStatus = await waitFor('index ready', async () => {
    const status = await page.evaluate(() => window.api.semanticIndexStatus())
    return status?.state === 'ready' ? status : null
  }, 20_000)
  assert('(b) enabling builds the index to ready', readyStatus?.state === 'ready' && readyStatus?.files === 4,
    `state=${readyStatus?.state} files=${readyStatus?.files} chunks=${readyStatus?.chunks} model=${readyStatus?.modelId}`)
  await page.waitForFunction(() => (document.querySelector('[data-testid="semantic-index-status"]')?.textContent || '').startsWith('Ready'), undefined, { timeout: 8000 }).catch(() => {})
  const statusLineText = (await statusLine.innerText()).trim()
  check('(b) Settings status line shows Ready (files, MB)', statusLineText.startsWith('Ready') && /MB\)/.test(statusLineText), `status=${JSON.stringify(statusLineText)}`)
  const query = await page.evaluate(() => window.api.semanticIndexQuery('binary search sorted array target', 8))
  assert('(b) semantic query finds src/search.ts as the top hit',
    query?.ok === true && query?.hits?.[0]?.path === 'src/search.ts' && query.hits[0].startLine === 1 && query.hits[0].snippet.includes('binarySearch'),
    `ok=${query?.ok} top=${query?.hits?.[0]?.path}:${query?.hits?.[0]?.lines} score=${query?.hits?.[0]?.score}`)
  assert('(b) store lives under userData and never inside the workspace',
    fs.existsSync(manifestPath) && path.resolve(storeDir).startsWith(path.resolve(userData))
      && !fs.existsSync(path.join(workspace, 'semantic-index')) && !fs.existsSync(path.join(workspace, '.semantic-index')),
    `manifest=${fs.existsSync(manifestPath)} store=${storeDir}`)
  const events = await page.evaluate(() => window.__semanticEvents || [])
  check('(b) status events streamed to the renderer', events.some((event) => event.state === 'indexing') && events.some((event) => event.state === 'ready'),
    `events=${events.map((event) => event.state).join(',')}`)

  // ── (e) .env and other excluded files are never in the manifest ──
  const manifestRaw = fs.readFileSync(manifestPath, 'utf8')
  const manifest = readManifest()
  const indexedPaths = Object.keys(manifest.files).sort()
  assert('(e) .env and other excluded files are never in the manifest',
    JSON.stringify(indexedPaths) === JSON.stringify(['README.md', 'src/extra.ts', 'src/math.ts', 'src/search.ts'])
      && !manifestRaw.includes('.env') && !manifestRaw.includes('SECRET_TOKEN')
      && !manifestRaw.includes('server.key') && !manifestRaw.includes('credential-notes')
      && !manifestRaw.includes('ignored.txt') && !manifestRaw.includes('node_modules') && !manifestRaw.includes('package-lock'),
    `indexed=${JSON.stringify(indexedPaths)}`)

  // ── (c) Edit one file -> only it re-indexes; delete a file -> its chunks go ──
  const beforeEdit = readManifest()
  const searchHashBefore = beforeEdit.files['src/search.ts'].hash
  const searchVectorBefore = fs.readFileSync(path.join(storeDir, 'vectors', beforeEdit.files['src/search.ts'].vectorFile))
  const eventsBeforeEdit = await page.evaluate(() => (window.__semanticEvents || []).length)
  fs.writeFileSync(path.join(workspace, 'src', 'math.ts'), 'export function multiplyNumbers(a: number, b: number) { return a * b }\n')
  const future = new Date(Date.now() + 2000)
  fs.utimesSync(path.join(workspace, 'src', 'math.ts'), future, future)
  const edited = await waitFor('incremental edit indexed', async () => {
    if (!fs.existsSync(manifestPath)) return null
    const current = readManifest()
    return current.files['src/math.ts']?.hash && current.files['src/math.ts'].hash !== beforeEdit.files['src/math.ts'].hash ? current : null
  }, 15_000)
  assert('(c) editing one file re-indexes only that file',
    !!edited && edited.files['src/search.ts']?.hash === searchHashBefore
      && fs.readFileSync(path.join(storeDir, 'vectors', edited.files['src/search.ts'].vectorFile)).equals(searchVectorBefore),
    `mathHashChanged=${!!(edited && edited.files['src/math.ts']?.hash !== beforeEdit.files['src/math.ts'].hash)} searchHashSame=${edited?.files['src/search.ts']?.hash === searchHashBefore}`)
  const editEvents = await waitFor('updatedFiles event', async () => {
    const current = await page.evaluate(() => window.__semanticEvents || [])
    return current.slice(eventsBeforeEdit).find((event) => event.updatedFiles === 1 && event.removedFiles === 0) || null
  }, 8000)
  assert('(c) incremental status reports updatedFiles=1, removedFiles=0',
    editEvents?.updatedFiles === 1 && editEvents?.removedFiles === 0,
    `event=${JSON.stringify(editEvents && { state: editEvents.state, updatedFiles: editEvents.updatedFiles, removedFiles: editEvents.removedFiles })}`)

  const eventsBeforeDelete = await page.evaluate(() => (window.__semanticEvents || []).length)
  fs.rmSync(path.join(workspace, 'src', 'extra.ts'))
  const afterDelete = await waitFor('deleted file removed', async () => {
    if (!fs.existsSync(manifestPath)) return null
    const current = readManifest()
    return current.files['src/extra.ts'] === undefined ? current : null
  }, 15_000)
  assert('(c) deleting a file removes its entry and vector file',
    !!afterDelete && !fs.existsSync(path.join(storeDir, 'vectors', beforeEdit.files['src/extra.ts'].vectorFile)) && !!afterDelete.files['src/search.ts'],
    `files=${afterDelete ? Object.keys(afterDelete.files).join(',') : 'missing'}`)
  const deleteEvent = await waitFor('removedFiles event', async () => {
    const current = await page.evaluate(() => window.__semanticEvents || [])
    return current.slice(eventsBeforeDelete).find((event) => event.removedFiles === 1) || null
  }, 8000)
  check('(c) incremental status reports removedFiles=1', deleteEvent?.removedFiles === 1, `event=${JSON.stringify(deleteEvent && { state: deleteEvent.state, updatedFiles: deleteEvent.updatedFiles, removedFiles: deleteEvent.removedFiles })}`)

  // ── (d) Clear removes the workspace index folder ──
  const clearButton = page.getByRole('button', { name: 'Clear index', exact: true })
  await clearButton.click()
  const cleared = await waitFor('folder removed', async () => !fs.existsSync(storeDir), 8000)
  const statusAfterClear = await page.evaluate(() => window.api.semanticIndexStatus())
  assert('(d) Clear index removes the workspace index folder',
    cleared === true && (statusAfterClear?.state === 'idle' || statusAfterClear?.state === 'off') && statusAfterClear?.files === 0,
    `folderExists=${fs.existsSync(storeDir)} state=${statusAfterClear?.state} files=${statusAfterClear?.files}`)
  await page.waitForFunction(() => (document.querySelector('[data-testid="semantic-index-status"]')?.textContent || '').trim() === 'No index yet', undefined, { timeout: 8000 }).catch(() => {})
  const afterClearText = (await statusLine.innerText()).trim()
  check('(d) Settings status line updates after Clear', afterClearText === 'No index yet', `status=${JSON.stringify(afterClearText)}`)
  await sleep(1200)
  check('(d) the cleared index stays cleared', !fs.existsSync(storeDir), `folderExists=${fs.existsSync(storeDir)}`)
} catch (error) {
  failed = true
  console.error(`ERROR  ${error instanceof Error ? error.message : String(error)}`)
} finally {
  await stopApp(app)
  try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* best effort */ }
}

const passed = results.filter((item) => item.ok).length
console.log(`\nSemantic index smoke: ${passed}/${results.length} passed (${stamp})`)
if (failed || passed !== results.length) process.exit(1)
