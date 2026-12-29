/**
 * Local-only real-app check for multi-root workspaces (#92).
 * Not part of CI and not part of `npm run smoke`.
 *
 *   npm.cmd run build
 *   node scripts/smoke-multi-root.mjs
 *
 * Launches the built Electron app with an isolated profile and two temp roots
 * (alpha, beta). On Windows, beta is put on a second drive with at least 4 GB
 * free so the cross-drive move checks can run. No network calls leave the machine.
 */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MIN_FREE_BYTES = 4 * 1024 * 1024 * 1024
function freeBytes(dir) {
  try {
    const stat = fs.statfsSync(dir)
    return Number(stat.bavail) * Number(stat.bsize)
  } catch {
    return 0
  }
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-multi-root-smoke-'))
const userData = path.join(tempRoot, 'user-data')
const alpha = path.join(tempRoot, 'alpha')
const tempDrive = path.parse(os.tmpdir()).root.toUpperCase()
const otherDrive = process.platform === 'win32'
  ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => `${letter}:\\`)
    .find((drive) => drive.toUpperCase() !== tempDrive && fs.existsSync(drive) && freeBytes(drive) >= MIN_FREE_BYTES)
  : undefined
const canCrossDrive = !!otherDrive && freeBytes(os.tmpdir()) >= MIN_FREE_BYTES
const betaParent = canCrossDrive ? fs.mkdtempSync(path.join(otherDrive, 'pit-multi-root-smoke-')) : tempRoot
const beta = path.join(betaParent, 'beta')
const outside = path.join(tempRoot, 'outside.txt')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(alpha, { recursive: true })
fs.mkdirSync(beta, { recursive: true })
fs.writeFileSync(path.join(alpha, 'a.md'), 'needle in alpha\n')
fs.writeFileSync(path.join(beta, 'b.md'), 'needle in beta\n')
fs.writeFileSync(outside, 'outside secret\n')

// Legacy single-path workspace: settings.workspacePath only, no workspace.json.
fs.writeFileSync(path.join(userData, 'recent-workspaces.json'), JSON.stringify({ version: 1, paths: [alpha] }, null, 2))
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
  workspacePath: alpha,
  teamMode: 'off',
  memoryEnabled: false,
  autoVerifyFix: false,
  workspaceRulesEnabled: false,
  modelCompareEnabled: false,
}, null, 2))
const workspaceFile = path.join(userData, 'workspace.json')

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

async function openCodeWindow(target, mainPage) {
  await mainPage.getByRole('group', { name: 'Application surface', exact: true }).getByRole('button', { name: 'Code', exact: true }).click()
  const start = Date.now()
  while (Date.now() - start < 20_000) {
    for (const win of target.windows()) {
      if (win === mainPage) continue
      try {
        const workspace = win.locator('[aria-label="Code workspace"]')
        if (await workspace.count()) {
          await workspace.first().waitFor({ state: 'visible', timeout: 5000 })
          await win.waitForLoadState('domcontentloaded')
          return win
        }
      } catch { /* window still loading */ }
    }
    await sleep(150)
  }
  throw new Error('Code window did not open')
}

async function treeRootNames(codePage) {
  return codePage.evaluate(() => [...document.querySelectorAll('[aria-label="Code explorer files"] [role="treeitem"][aria-level="1"]')]
    .map((el) => el.getAttribute('aria-label'))
    .filter(Boolean))
}

const workspaceGet = (page) => page.evaluate(() => window.api.workspaceGet())
const workspaceSearch = (page, query) => page.evaluate((q) => window.api.workspaceSearch({ query: q }), query)

const MOVE_FILE_COUNT = 16
const MOVE_FILE_BYTES = 64 * 1024 * 1024
const MOVE_TOTAL_BYTES = MOVE_FILE_COUNT * MOVE_FILE_BYTES
function makeBigFolder(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const chunk = Buffer.alloc(MOVE_FILE_BYTES, 0x5a)
  for (let index = 0; index < MOVE_FILE_COUNT; index++) {
    fs.writeFileSync(path.join(dir, `part-${String(index).padStart(2, '0')}.bin`), chunk)
  }
}
const folderBytes = (dir) => fs.readdirSync(dir).reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0)
const tempEntries = (dir) => fs.readdirSync(dir).filter((name) => name.startsWith('.pit-copy-'))
const startMove = (page, from, to, op) => page.evaluate(({ from, to, op }) => {
  window.__movePromises[op] = window.api.rename(from, to, op)
}, { from, to, op })
const waitMove = (page, op, timeoutMs) => page.evaluate(({ op, timeoutMs }) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve({ timeout: true }), timeoutMs)
  window.__movePromises[op].then(
    (result) => { clearTimeout(timer); resolve(result) },
    (error) => { clearTimeout(timer); resolve({ error: String(error) }) },
  )
}), { op, timeoutMs })

try {
  // ── (a) Legacy workspace opens unchanged ───────────────────────────────────
  let launched = await launchApp()
  app = launched.app
  let mainPage = launched.page
  let codePage = await openCodeWindow(app, mainPage)
  const legacy = await workspaceGet(mainPage)
  const legacyRoots = legacy?.workspace?.roots || []
  assert('(a) legacy workspace settings load as one root with the same path',
    legacyRoots.length === 1 && path.resolve(legacyRoots[0].path).toLowerCase() === path.resolve(alpha).toLowerCase(),
    `roots=${legacyRoots.map((r) => r.path).join(',')}`)
  const legacyTree = await waitFor('legacy tree root', async () => {
    const names = await treeRootNames(codePage)
    return names.includes('alpha') ? names : null
  }, 10_000)
  assert('(a) file tree shows the legacy folder as its root node', Array.isArray(legacyTree) && legacyTree.includes('alpha'), `tree=${JSON.stringify(legacyTree)}`)
  check('(a) loading a legacy workspace does not write workspace.json yet', !fs.existsSync(workspaceFile))

  // ── (b) Add second root: tree shows both ───────────────────────────────────
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, beta)
  await codePage.getByRole('button', { name: 'Add folder to workspace', exact: true }).click()
  const twoRoots = await waitFor('two roots stored', async () => {
    const snapshot = await workspaceGet(mainPage)
    const roots = snapshot?.workspace?.roots || []
    return roots.length === 2 ? roots : null
  }, 10_000)
  assert('(b) add folder to workspace stores two roots in workspace.json with a schema version',
    Array.isArray(twoRoots) && fs.existsSync(workspaceFile) && (() => {
      const record = JSON.parse(fs.readFileSync(workspaceFile, 'utf-8'))
      return record.schemaVersion === 1 && record.workspace.roots.length === 2
    })(),
    `roots=${JSON.stringify((twoRoots || []).map((r) => r.name))}`)
  const twoRootTree = await waitFor('tree shows both roots', async () => {
    const names = await treeRootNames(codePage)
    return names.includes('alpha') && names.includes('beta') ? names : null
  }, 10_000)
  assert('(b) file tree shows both roots as top nodes with their names',
    Array.isArray(twoRootTree) && twoRootTree.includes('alpha') && twoRootTree.includes('beta'),
    `tree=${JSON.stringify(twoRootTree)}`)
  const treeFiles = await waitFor('a.md and b.md visible in the tree', async () => {
    const names = await codePage.evaluate(() => [...document.querySelectorAll('[aria-label="Code explorer files"] [role="treeitem"]')].map((el) => el.textContent || ''))
    return names.some((text) => text.includes('a.md')) && names.some((text) => text.includes('b.md')) ? names : null
  }, 10_000)
  check('(b) explorer loads files from both roots', Array.isArray(treeFiles))

  // ── (c) Search hits in both roots with labels ──────────────────────────────
  const search = await workspaceSearch(mainPage, 'needle')
  const hits = Array.isArray(search?.matches) ? search.matches : []
  const labels = [...new Set(hits.map((hit) => hit.root))].sort()
  const hitPaths = hits.map((hit) => hit.path.replace(/\\/g, '/'))
  assert('(c) search spans both roots and labels every hit with its root',
    labels.includes('alpha') && labels.includes('beta')
      && hitPaths.some((file) => file.endsWith('/alpha/a.md')) && hitPaths.some((file) => file.endsWith('/beta/b.md')),
    `labels=${JSON.stringify(labels)} hits=${hits.length}`)

  // ── (d) Agent read in root 2 OK; path outside both roots refused ───────────
  const readBeta = await mainPage.evaluate(({ betaPath, alphaPath, file }) => window.api.toolExecute({
    name: 'read_file', args: { path: file }, workspace: alphaPath, sessionId: 'smoke-multi-root',
  }), { betaPath: beta, alphaPath: alpha, file: path.join(beta, 'b.md') })
  assert('(d) agent read_file in root 2 returns the file content',
    typeof readBeta?.result === 'string' && readBeta.result.includes('needle in beta'),
    `result=${String(readBeta?.result || readBeta?.error || '').slice(0, 80)}`)
  const writeOutside = await mainPage.evaluate(({ outsidePath, alphaPath }) => window.api.toolExecute({
    name: 'write_file', args: { path: outsidePath, content: 'blocked' }, workspace: alphaPath, sessionId: 'smoke-multi-root',
  }), { outsidePath: path.join(tempRoot, 'blocked.txt'), alphaPath: alpha })
  const blockedFile = path.join(tempRoot, 'blocked.txt')
  assert('(d) agent write outside both roots is refused and nothing is written',
    typeof writeOutside?.error === 'string' && writeOutside.error.includes('inside the open workspace') && !fs.existsSync(blockedFile),
    `error=${String(writeOutside?.error || '').slice(0, 90)}`)
  const fsReadOutside = await mainPage.evaluate((file) => window.api.readFile(file), outside)
  assert('(d) fs read outside both roots is refused', typeof fsReadOutside?.error === 'string' && fsReadOutside.error.includes('outside the open workspace'),
    `error=${String(fsReadOutside?.error || '').slice(0, 90)}`)

  // ── (e) Restart restores both roots ────────────────────────────────────────
  await stopApp(app)
  app = null
  launched = await launchApp()
  app = launched.app
  mainPage = launched.page
  codePage = await openCodeWindow(app, mainPage)
  const restored = await waitFor('two roots after restart', async () => {
    const snapshot = await workspaceGet(mainPage)
    const roots = snapshot?.workspace?.roots || []
    return roots.length === 2 ? roots : null
  }, 12_000)
  const restoredTree = await waitFor('tree after restart', async () => {
    const names = await treeRootNames(codePage)
    return names.includes('alpha') && names.includes('beta') ? names : null
  }, 12_000)
  assert('(e) restart restores both roots from workspace.json',
    Array.isArray(restored) && restored.length === 2 && Array.isArray(restoredTree),
    `roots=${JSON.stringify((restored || []).map((r) => r.name))} tree=${JSON.stringify(restoredTree)}`)

  // ── (f) Cross-drive move: banner, Cancel, then completed move ──────────────
  if (!canCrossDrive) {
    console.log('SKIP  (f) cross-drive move checks: no second drive with 4 GB free')
  } else {
    const cancelName = 'big-move-cancelled'
    const doneName = 'big-move-done'
    const cancelFrom = path.join(alpha, cancelName)
    const cancelTo = path.join(beta, cancelName)
    const doneFrom = path.join(alpha, doneName)
    const doneTo = path.join(beta, doneName)
    makeBigFolder(cancelFrom)
    makeBigFolder(doneFrom)
    await mainPage.evaluate(() => {
      window.__bannerSeen = { labels: [], cancelFor: [] }
      window.__moveEvents = []
      window.__movePromises = {}
      window.api.onRenameProgress((progress) => {
        window.__moveEvents.push(JSON.parse(JSON.stringify(progress)))
      })
      setInterval(() => {
        for (const row of document.querySelectorAll('.vd-move-progress-row')) {
          const label = row.querySelector('.vd-move-progress-label')?.textContent || ''
          if (label && !window.__bannerSeen.labels.includes(label)) window.__bannerSeen.labels.push(label)
          if (!row.querySelector('button')) continue
          const name = label.replace(/^Moving /, '').split(':')[0]
          if (name && !window.__bannerSeen.cancelFor.includes(name)) window.__bannerSeen.cancelFor.push(name)
        }
      }, 25)
    })
    const banner = mainPage.locator('.vd-move-progress')

    await startMove(mainPage, cancelFrom, cancelTo, 'smoke-multi-root-cancel')
    const cancelRow = banner.locator('.vd-move-progress-row', { hasText: `Moving ${cancelName}:` })
    await cancelRow.waitFor({ state: 'visible', timeout: 20_000 })
    const cancelLabel = ((await cancelRow.locator('.vd-move-progress-label').textContent()) || '').trim()
    const cancelButton = cancelRow.getByRole('button', { name: 'Cancel', exact: true })
    assert('(f) progress banner shows the moving folder and a visible Cancel button',
      cancelLabel.startsWith(`Moving ${cancelName}: `) && await cancelButton.isVisible(), `label=${JSON.stringify(cancelLabel)}`)
    await cancelButton.click()
    const cancelResult = await waitMove(mainPage, 'smoke-multi-root-cancel', 30_000)
    assert('(f) Cancel returns the cancelled result',
      cancelResult?.cancelled === true && cancelResult?.error === 'Move cancelled.', `result=${JSON.stringify(cancelResult)}`)
    const bannerHidden = await waitFor('banner clears after cancel', async () => (await banner.count()) === 0, 10_000)
    assert('(f) progress banner clears after Cancel', bannerHidden === true)
    assert('(f) cancelled move keeps the source files and leaves no destination folder or temp entry',
      fs.readdirSync(cancelFrom).length === MOVE_FILE_COUNT && !fs.existsSync(cancelTo) && tempEntries(beta).length === 0,
      `files=${fs.readdirSync(cancelFrom).length} temps=${JSON.stringify(tempEntries(beta))}`)
    const cancelPhases = await mainPage.evaluate(() => window.__moveEvents.filter((e) => e.operationId === 'smoke-multi-root-cancel').map((e) => e.phase))
    assert('(f) cancelled move reported copying and ended with cancelled',
      cancelPhases.includes('copying') && cancelPhases[cancelPhases.length - 1] === 'cancelled', `phases=${cancelPhases.join(',')}`)

    await startMove(mainPage, doneFrom, doneTo, 'smoke-multi-root-done')
    const doneRow = banner.locator('.vd-move-progress-row', { hasText: `Moving ${doneName}:` })
    await doneRow.waitFor({ state: 'visible', timeout: 20_000 })
    assert('(f) progress banner shows Cancel while the move copies',
      await doneRow.getByRole('button', { name: 'Cancel', exact: true }).isVisible())
    const doneResult = await waitMove(mainPage, 'smoke-multi-root-done', 180_000)
    assert('(f) cross-drive move completes with success', doneResult?.success === true, `result=${JSON.stringify(doneResult)}`)
    const doneBannerHidden = await waitFor('banner clears after done', async () => (await banner.count()) === 0, 15_000)
    assert('(f) progress banner clears after the move completes', doneBannerHidden === true)
    assert('(f) completed move copies all files and bytes across drives and removes the source',
      fs.existsSync(doneTo) && fs.readdirSync(doneTo).length === MOVE_FILE_COUNT && folderBytes(doneTo) === MOVE_TOTAL_BYTES
        && !fs.existsSync(doneFrom) && tempEntries(beta).length === 0,
      `files=${fs.existsSync(doneTo) ? fs.readdirSync(doneTo).length : 0} bytes=${fs.existsSync(doneTo) ? folderBytes(doneTo) : 0}/${MOVE_TOTAL_BYTES}`)
    const seen = await mainPage.evaluate(() => window.__bannerSeen)
    const doneLabels = seen.labels.filter((text) => text.startsWith(`Moving ${doneName}: `))
    const percentPattern = new RegExp(`^\\d+% \\(\\d+\\/${MOVE_FILE_COUNT} files\\)$`)
    assert('(f) banner showed percent, file counts and Cancel for the moving folder',
      doneLabels.some((text) => percentPattern.test(text.replace(`Moving ${doneName}: `, '')))
        && seen.cancelFor.includes(cancelName) && seen.cancelFor.includes(doneName),
      `labels=${JSON.stringify(doneLabels.slice(-2))} cancelFor=${JSON.stringify(seen.cancelFor)}`)
    const doneEvents = await mainPage.evaluate(() => window.__moveEvents.filter((e) => e.operationId === 'smoke-multi-root-done'))
    assert('(f) move progress reported copied bytes and ended with done',
      doneEvents.some((e) => e.phase === 'copying' && e.bytesCopied > 0 && e.totalBytes === MOVE_TOTAL_BYTES)
        && doneEvents[doneEvents.length - 1]?.phase === 'done',
      `phases=${[...new Set(doneEvents.map((e) => e.phase))].join(',')}`)
  }

  // ── (g) Remove root 2; its paths are refused afterwards ────────────────────
  await codePage.getByRole('button', { name: 'Remove beta from workspace', exact: true }).click()
  const afterRemove = await waitFor('one root after remove', async () => {
    const snapshot = await workspaceGet(mainPage)
    const roots = snapshot?.workspace?.roots || []
    return roots.length === 1 ? roots : null
  }, 10_000)
  assert('(g) removing root 2 leaves only the primary root', Array.isArray(afterRemove) && afterRemove.length === 1, `roots=${JSON.stringify((afterRemove || []).map((r) => r.name))}`)
  const treeAfterRemove = await waitFor('tree without beta', async () => {
    const names = await treeRootNames(codePage)
    return names.includes('alpha') && !names.includes('beta') ? names : null
  }, 10_000)
  assert('(g) removed root disappears from the file tree', Array.isArray(treeAfterRemove), `tree=${JSON.stringify(treeAfterRemove)}`)
  const refused = await mainPage.evaluate((dir) => window.api.readDirectory(dir), beta)
  assert('(g) paths in the removed root are refused',
    refused && typeof refused === 'object' && !Array.isArray(refused) && typeof refused.error === 'string' && refused.error.includes('outside the open workspace'),
    `result=${JSON.stringify(refused).slice(0, 100)}`)
  const writeRemoved = await mainPage.evaluate(({ file, alphaPath }) => window.api.toolExecute({
    name: 'write_file', args: { path: file, content: 'no' }, workspace: alphaPath, sessionId: 'smoke-multi-root',
  }), { file: path.join(beta, 'after-remove.txt'), alphaPath: alpha })
  assert('(g) agent write to the removed root is refused',
    typeof writeRemoved?.error === 'string' && !fs.existsSync(path.join(beta, 'after-remove.txt')),
    `error=${String(writeRemoved?.error || '').slice(0, 90)}`)
} catch (error) {
  check('smoke run completed without throwing', false, error instanceof Error ? error.message : String(error))
} finally {
  await stopApp(app)
  for (const dir of new Set([tempRoot, betaParent])) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const failed = results.filter((item) => !item.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length) process.exitCode = 1
