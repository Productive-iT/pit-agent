/**
 * Local-only real-app check for chat folders and pinned conversations (#90).
 * Not part of CI and not part of `npm run smoke`.
 *
 *   npm.cmd run build
 *   node scripts/smoke-chat-folders.mjs
 *
 * Launches the built Electron app with an isolated profile seeded with a v1
 * conversation store fixture (old chats + store.json without schemaVersion).
 * No network calls leave the machine.
 */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-chat-folders-smoke-'))
const userData = path.join(tempRoot, 'user-data')
const workspace = path.join(tempRoot, 'workspace')
const conversationsDir = path.join(userData, 'conversations')
fs.mkdirSync(conversationsDir, { recursive: true })
fs.mkdirSync(workspace, { recursive: true })
fs.writeFileSync(path.join(workspace, 'README.md'), '# Chat folders fixture workspace\n')

// ── v1 fixture: old chats with no folderId/pinnedAt, and a v1 store without schemaVersion ──
const V1_STORE = JSON.stringify({ pins: ['legacy-alpha'], folders: [{ id: 'legacy', name: 'Legacy folder' }] }, null, 2)
fs.writeFileSync(path.join(conversationsDir, 'store.json'), V1_STORE)
fs.writeFileSync(path.join(conversationsDir, 'legacy-alpha.json'), JSON.stringify({
  version: 2,
  id: 'legacy-alpha',
  title: 'Old alpha chat',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  messages: [
    { id: 'alpha-1', role: 'user', content: 'Keyword inside folder message alpha', timestamp: 1_700_000_000_000 },
    { id: 'alpha-2', role: 'assistant', content: 'Legacy answer alpha', timestamp: 1_700_000_000_500 },
  ],
}, null, 2))
fs.writeFileSync(path.join(conversationsDir, 'legacy-beta.json'), JSON.stringify({
  version: 2,
  id: 'legacy-beta',
  title: 'Old beta chat',
  createdAt: 1_700_000_002_000,
  updatedAt: 1_700_000_003_000,
  messages: [
    { id: 'beta-1', role: 'user', content: 'Second legacy question beta', timestamp: 1_700_000_002_000 },
    { id: 'beta-2', role: 'assistant', content: 'Legacy answer beta', timestamp: 1_700_000_002_500 },
  ],
}, null, 2))

fs.writeFileSync(path.join(userData, 'recent-workspaces.json'), JSON.stringify({ version: 1, paths: [workspace] }, null, 2))
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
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
  teamMode: 'off',
  memoryEnabled: false,
  autoVerifyFix: false,
  workspaceRulesEnabled: false,
}, null, 2))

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

async function openSessions(page) {
  const heading = page.getByRole('heading', { name: 'Sessions', exact: true })
  if (!(await heading.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'Open chat history', exact: true }).click()
  }
  await heading.waitFor({ state: 'visible', timeout: 15_000 })
}
const card = (page, id) => page.locator(`[data-session-id="${id}"]`)
const folderSection = (page, name) => page.locator(`section[aria-label="Folder ${name}"]`)
const folderOrder = (page) => page.evaluate(() => [...document.querySelectorAll('section[data-folder-id]')]
  .map((el) => el.getAttribute('aria-label'))
  .filter((label) => label && label.startsWith('Folder ')))
const pinnedIds = (page) => page.evaluate(() => {
  const section = document.querySelector('section[aria-label="Pinned chats"]')
  return section ? [...section.querySelectorAll('[data-session-id]')].map((el) => el.getAttribute('data-session-id')) : []
})
const readStore = () => JSON.parse(fs.readFileSync(path.join(conversationsDir, 'store.json'), 'utf8'))
const readConversation = (id) => JSON.parse(fs.readFileSync(path.join(conversationsDir, `${id}.json`), 'utf8'))

async function createFolder(page, name) {
  await page.getByRole('button', { name: 'New folder', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New folder', exact: true })
  await dialog.waitFor({ state: 'visible', timeout: 8000 })
  await dialog.getByLabel('Folder name', { exact: true }).fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 8000 })
}

async function moveChatToFolder(page, title, folderName) {
  await page.getByRole('button', { name: `Chat actions for ${title}`, exact: true }).click()
  const menu = page.getByRole('menu', { name: `Actions for ${title}`, exact: true })
  await menu.waitFor({ state: 'visible', timeout: 8000 })
  await menu.getByRole('menuitem', { name: `Move to ${folderName}`, exact: true }).click()
  await menu.waitFor({ state: 'hidden', timeout: 8000 })
}

try {
  const launched = await launchApp()
  app = launched.app
  let page = launched.page
  await openSessions(page)

  // ── (a) Old chats visible after migration; v1 store backup written once on first migrated write ──
  await card(page, 'legacy-alpha').waitFor({ state: 'visible', timeout: 10_000 })
  await card(page, 'legacy-beta').waitFor({ state: 'visible', timeout: 10_000 })
  const legacyVisible = (await card(page, 'legacy-alpha').innerText()).includes('Old alpha chat')
    && (await card(page, 'legacy-beta').innerText()).includes('Old beta chat')
  assert('(a) old chats are visible after loading the v1 store', legacyVisible)
  const storeBeforeWrite = fs.readFileSync(path.join(conversationsDir, 'store.json'), 'utf8')
  check('(a) reading the v1 store writes nothing', storeBeforeWrite === V1_STORE && !fs.existsSync(path.join(conversationsDir, 'store.json.v1.bak')))

  await createFolder(page, 'Work')
  await folderSection(page, 'Work').waitFor({ state: 'visible', timeout: 8000 })
  const migrated = readStore()
  const backupPath = path.join(conversationsDir, 'store.json.v1.bak')
  assert('(a) first migrated write backs up the original v1 store to store.json.v1.bak once',
    migrated.schemaVersion === 2 && migrated.folders.some((folder) => folder.name === 'Work')
      && fs.existsSync(backupPath) && fs.readFileSync(backupPath, 'utf8') === V1_STORE,
    `schema=${migrated.schemaVersion} folders=${migrated.folders.map((folder) => folder.name).join(',')} bak=${fs.existsSync(backupPath)}`)
  assert('(a) v1 store contents load as version 2 with no folders and nothing pinned',
    !(await page.locator('section[aria-label="Folder Legacy folder"]').count())
      && !(await card(page, 'legacy-alpha').getAttribute('title') || '').includes('Pinned')
      && (await folderSection(page, 'Work').innerText()).includes('No chats'),
    `folders=${JSON.stringify(migrated.folders.map((folder) => folder.name))}`)

  // ── (b) Create folders, move, pin, and check order before and after a restart ──
  await createFolder(page, 'Ideas')
  await folderSection(page, 'Ideas').waitFor({ state: 'visible', timeout: 8000 })
  await moveChatToFolder(page, 'Old alpha chat', 'Work')
  await waitFor('alpha chat inside Work', async () => (await folderSection(page, 'Work').innerText()).includes('Old alpha chat'), 8000)
  assert('(b) moving a chat puts it inside the folder',
    (await folderSection(page, 'Work').innerText()).includes('Old alpha chat')
      && readConversation('legacy-alpha').folderId === readStore().folders.find((folder) => folder.name === 'Work').id,
    `folderId=${readConversation('legacy-alpha').folderId}`)

  await page.getByRole('button', { name: 'Chat actions for Old beta chat', exact: true }).click()
  await page.getByRole('menu', { name: 'Actions for Old beta chat', exact: true }).getByRole('menuitem', { name: 'Pin', exact: true }).click()
  await waitFor('pinned section shows beta', async () => (await pinnedIds(page)).includes('legacy-beta'), 8000)
  const betaAfterPin = readConversation('legacy-beta')
  assert('(b) pinning a chat stores pinned and pinnedAt on disk and shows it in Pinned',
    betaAfterPin.pinned === true && typeof betaAfterPin.pinnedAt === 'number' && (await pinnedIds(page)).includes('legacy-beta'),
    `pinned=${betaAfterPin.pinned} pinnedAt=${betaAfterPin.pinnedAt}`)

  await page.getByRole('button', { name: 'Folder actions for Ideas', exact: true }).click()
  await page.getByRole('menu', { name: 'Actions for folder Ideas', exact: true }).getByRole('menuitem', { name: 'Pin folder', exact: true }).click()
  const orderedBeforeRestart = await waitFor('pinned folder first', async () => {
    const order = await folderOrder(page)
    return order[0] === 'Folder Ideas' && order.includes('Folder Work') ? order : null
  }, 8000)
  assert('(b) pinned folder sorts before the unpinned folder',
    JSON.stringify(orderedBeforeRestart) === JSON.stringify(['Folder Ideas', 'Folder Work'])
      && readStore().folders.find((folder) => folder.name === 'Ideas').pinned === true,
    `order=${JSON.stringify(orderedBeforeRestart)}`)
  const backupAfterWrites = fs.readFileSync(backupPath, 'utf8')
  check('(b) later store writes never overwrite the .v1.bak backup and leave no temp files',
    backupAfterWrites === V1_STORE && fs.readdirSync(conversationsDir).filter((name) => name.endsWith('.tmp')).length === 0
      && fs.readdirSync(conversationsDir).filter((name) => name.endsWith('.v1.bak')).length === 1)

  await stopApp(app)
  app = null
  const relaunched = await launchApp()
  app = relaunched.app
  page = relaunched.page
  await openSessions(page)
  const orderAfterRestart = await waitFor('order after restart', async () => {
    const order = await folderOrder(page)
    return order.length === 2 ? order : null
  }, 10_000)
  const pinnedAfterRestart = await waitFor('pins after restart', async () => {
    const ids = await pinnedIds(page)
    return ids.includes('legacy-beta') ? ids : null
  }, 10_000)
  assert('(b) pin and folder order are correct after restart',
    JSON.stringify(orderAfterRestart) === JSON.stringify(['Folder Ideas', 'Folder Work'])
      && Array.isArray(pinnedAfterRestart) && pinnedAfterRestart.includes('legacy-beta')
      && (await folderSection(page, 'Work').innerText()).includes('Old alpha chat')
      && !(await folderSection(page, 'Work').innerText()).includes('Old beta chat'),
    `order=${JSON.stringify(orderAfterRestart)} pinned=${JSON.stringify(pinnedAfterRestart)}`)

  // ── (c) Search finds a chat inside a folder and shows its folder name ──
  const search = page.getByLabel('Search saved chats', { exact: true })
  await search.fill('Keyword inside')
  await page.getByLabel('Search results across folders', { exact: true }).waitFor({ state: 'visible', timeout: 8000 })
  const alphaBadge = page.getByTestId('search-folder-legacy-alpha')
  await alphaBadge.waitFor({ state: 'visible', timeout: 8000 })
  assert('(c) search finds a chat inside a folder and shows the folder name on the hit',
    (await alphaBadge.innerText()).trim() === 'Work'
      && (await page.getByLabel('Search results across folders', { exact: true }).innerText()).includes('Old alpha chat'),
    `badge=${JSON.stringify((await alphaBadge.innerText()).trim())}`)
  await search.fill('Old beta')
  const betaBadge = page.getByTestId('search-folder-legacy-beta')
  await betaBadge.waitFor({ state: 'visible', timeout: 8000 })
  check('(c) search also finds pinned chats and labels them with their folder',
    (await betaBadge.innerText()).trim() === 'No folder'
      && (await page.getByLabel('Search results across folders', { exact: true }).innerText()).includes('Old beta chat'),
    `badge=${JSON.stringify((await betaBadge.innerText()).trim())}`)
  await search.fill('')

  // ── (d) Delete folder and keep chats: chats move to "No folder" ──
  await page.getByRole('button', { name: 'Folder actions for Work', exact: true }).click()
  await page.getByRole('menu', { name: 'Actions for folder Work', exact: true }).getByRole('menuitem', { name: 'Delete', exact: true }).click()
  const keepDialog = page.getByRole('dialog', { name: 'Delete folder Work', exact: true })
  await keepDialog.waitFor({ state: 'visible', timeout: 8000 })
  await keepDialog.getByRole('button', { name: 'Delete folder and keep chats', exact: true }).click()
  await keepDialog.waitFor({ state: 'hidden', timeout: 8000 })
  await waitFor('chat moved to No folder', async () => (await page.locator('section[aria-label="No folder"]').innerText()).includes('Old alpha chat'), 8000)
  const alphaAfterKeep = readConversation('legacy-alpha')
  assert('(d) deleting a folder with the default option keeps the chat in No folder',
    (await folderSection(page, 'Work').count()) === 0
      && (await page.locator('section[aria-label="No folder"]').innerText()).includes('Old alpha chat')
      && alphaAfterKeep.folderId === null
      && alphaAfterKeep.messages[0].content === 'Keyword inside folder message alpha'
      && !readStore().folders.some((folder) => folder.name === 'Work'),
    `folderId=${alphaAfterKeep.folderId} folders=${readStore().folders.map((folder) => folder.name).join(',')}`)

  // ── (e) Delete folder and its chats: second explicit confirm, then chat files are deleted ──
  await createFolder(page, 'Trash')
  await folderSection(page, 'Trash').waitFor({ state: 'visible', timeout: 8000 })
  await moveChatToFolder(page, 'Old beta chat', 'Trash')
  await waitFor('beta chat inside Trash', async () => (await folderSection(page, 'Trash').innerText()).includes('Old beta chat'), 8000)
  await page.getByRole('button', { name: 'Folder actions for Trash', exact: true }).click()
  await page.getByRole('menu', { name: 'Actions for folder Trash', exact: true }).getByRole('menuitem', { name: 'Delete', exact: true }).click()
  const deleteDialog = page.getByRole('dialog', { name: 'Delete folder Trash', exact: true })
  await deleteDialog.waitFor({ state: 'visible', timeout: 8000 })
  await deleteDialog.getByRole('button', { name: 'Delete folder and its chats', exact: true }).click()
  await deleteDialog.getByRole('button', { name: 'Delete folder and chats', exact: true }).waitFor({ state: 'visible', timeout: 8000 })
  const betaFile = path.join(conversationsDir, 'legacy-beta.json')
  assert('(e) "Delete folder and its chats" needs the second confirm: nothing is deleted yet',
    fs.existsSync(betaFile) && (await deleteDialog.innerText()).includes('This cannot be undone.'),
    `betaExists=${fs.existsSync(betaFile)}`)
  await deleteDialog.getByRole('button', { name: 'Delete folder and chats', exact: true }).click()
  await deleteDialog.waitFor({ state: 'hidden', timeout: 8000 })
  await waitFor('beta chat removed', async () => (await card(page, 'legacy-beta').count()) === 0, 8000)
  assert('(e) confirming deletes the folder and its chats from disk',
    (await folderSection(page, 'Trash').count()) === 0
      && !fs.existsSync(path.join(conversationsDir, 'legacy-beta.json'))
      && !fs.existsSync(path.join(conversationsDir, 'legacy-beta.json.bak'))
      && !readStore().folders.some((folder) => folder.name === 'Trash')
      && fs.existsSync(path.join(conversationsDir, 'legacy-alpha.json')),
    `trashFolder=${readStore().folders.some((folder) => folder.name === 'Trash')} betaExists=${fs.existsSync(path.join(conversationsDir, 'legacy-beta.json'))}`)
} catch (error) {
  failed = true
  console.error(`ERROR  ${error instanceof Error ? error.message : String(error)}`)
} finally {
  await stopApp(app)
  try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* best effort */ }
}

const passed = results.filter((item) => item.ok).length
console.log(`\nChat folders smoke: ${passed}/${results.length} passed (${stamp})`)
if (failed || passed !== results.length) process.exit(1)
