/**
 * Local-only real-app check for cross-drive move progress and cancel (#92).
 * Not part of CI and not part of `npm run smoke`.
 *
 *   npm.cmd run build
 *   node scripts/smoke-cross-drive-move.mjs
 *
 * Needs Windows and two drives with at least 4 GB free each.
 * Launches the built Electron app with an isolated profile and two workspace
 * roots on different drives. Moves a 1 GB folder twice (16 x 64 MB files):
 * once cancelled with the banner Cancel button, once completed.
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
const FILE_COUNT = 16
const FILE_BYTES = 64 * 1024 * 1024
const TOTAL_BYTES = FILE_COUNT * FILE_BYTES
const MIN_FREE_BYTES = 4 * 1024 * 1024 * 1024
const CANCEL_NAME = 'big-move-cancelled'
const DONE_NAME = 'big-move-done'
const CANCEL_OP = 'smoke-cross-drive-cancel'
const DONE_OP = 'smoke-cross-drive-done'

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

function freeBytes(dir) {
  try {
    const stat = fs.statfsSync(dir)
    return Number(stat.bavail) * Number(stat.bsize)
  } catch {
    return 0
  }
}

if (process.platform !== 'win32') {
  console.log('FAIL  this check needs Windows and two drives')
  process.exit(1)
}

// Pick two drives with enough free space; prefer the temp drive as the source.
const driveCandidates = 'CDEFGHIJKLMNOPQRSTUVWXYZ'
  .split('')
  .map((letter) => `${letter}:\\`)
  .filter((drive) => fs.existsSync(drive) && freeBytes(drive) >= MIN_FREE_BYTES)
const tempDrive = path.parse(os.tmpdir()).root.toUpperCase()
const srcDrive = driveCandidates.includes(tempDrive) ? tempDrive : driveCandidates[0]
const dstDrive = driveCandidates.find((drive) => drive !== srcDrive)
if (!srcDrive || !dstDrive) {
  console.log('FAIL  this check needs two drives with at least 4 GB free each')
  process.exit(1)
}

let profileBase = null
let srcRoot = null
let dstRoot = null
let app = null

const electronPath = createRequire(import.meta.url)('electron')
const env = Object.fromEntries(
  ['PATH', 'SystemRoot', 'WINDIR', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'USERPROFILE']
    .map((key) => [key, process.env[key]])
    .filter(([, value]) => value),
)
Object.assign(env, { VD_AGENT_DISABLE_ENV_IMPORT: '1', VD_AGENT_QA_DIALOGS: '1' })

async function launchApp(userData) {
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
  if (pid) {
    try { execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' }) } catch { /* already gone */ }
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

function writeWorkspace(userData, srcRootPath, dstRootPath) {
  fs.writeFileSync(path.join(userData, 'workspace.json'), JSON.stringify({
    schemaVersion: 1,
    workspace: {
      id: 'ws-smoke-cross-drive-move',
      primaryRootId: 'root-1',
      roots: [
        { id: 'root-1', path: srcRootPath, name: path.basename(srcRootPath) },
        { id: 'root-2', path: dstRootPath, name: path.basename(dstRootPath) },
      ],
    },
  }, null, 2))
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
    workspacePath: srcRootPath,
    teamMode: 'off',
    memoryEnabled: false,
    autoVerifyFix: false,
    workspaceRulesEnabled: false,
    modelCompareEnabled: false,
  }, null, 2))
}

function makeBigFolder(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const chunk = Buffer.alloc(FILE_BYTES, 0x5a)
  for (let index = 0; index < FILE_COUNT; index++) {
    fs.writeFileSync(path.join(dir, `part-${String(index).padStart(2, '0')}.bin`), chunk)
  }
}

const tempEntries = (dir) => fs.readdirSync(dir).filter((name) => name.startsWith('.pit-copy-'))
const folderBytes = (dir) => fs.readdirSync(dir).reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0)

try {
  console.log(`Source drive: ${srcDrive}  Destination drive: ${dstDrive}`)
  profileBase = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-cross-drive-profile-'))
  const userData = path.join(profileBase, 'user-data')
  srcRoot = fs.mkdtempSync(path.join(srcDrive, 'pit-move-smoke-src-'))
  dstRoot = fs.mkdtempSync(path.join(dstDrive, 'pit-move-smoke-dst-'))
  fs.mkdirSync(userData, { recursive: true })
  const cancelFrom = path.join(srcRoot, CANCEL_NAME)
  const cancelTo = path.join(dstRoot, CANCEL_NAME)
  const doneFrom = path.join(srcRoot, DONE_NAME)
  const doneTo = path.join(dstRoot, DONE_NAME)
  makeBigFolder(cancelFrom)
  makeBigFolder(doneFrom)
  writeWorkspace(userData, srcRoot, dstRoot)

  const launched = await launchApp(userData)
  app = launched.app
  const page = launched.page

  // ── (a) App loads both roots on different drives ───────────────────────────
  const roots = await waitFor('two workspace roots', async () => {
    const snapshot = await page.evaluate(() => window.api.workspaceGet())
    const list = snapshot?.workspace?.roots || []
    return list.length === 2 ? list : null
  }, 15_000)
  assert('(a) app starts with two workspace roots on different drives',
    Array.isArray(roots) && path.parse(roots[0].path).root.toLowerCase() !== path.parse(roots[1].path).root.toLowerCase(),
    `roots=${(roots || []).map((r) => r.path).join(', ')}`)

  // Record banner labels and which rows show a Cancel button while moves run.
  await page.evaluate(() => {
    window.__bannerSeen = { labels: [], cancelFor: [] }
    window.__moveEvents = []
    window.__movePromises = {}
    window.api.onRenameProgress((progress) => {
      window.__moveEvents.push(JSON.parse(JSON.stringify(progress)))
    })
    window.__bannerTimer = setInterval(() => {
      for (const row of document.querySelectorAll('.vd-move-progress-row')) {
        const label = row.querySelector('.vd-move-progress-label')?.textContent || ''
        if (label && !window.__bannerSeen.labels.includes(label)) window.__bannerSeen.labels.push(label)
        if (!row.querySelector('button')) continue
        const name = label.replace(/^Moving /, '').split(':')[0]
        if (name && !window.__bannerSeen.cancelFor.includes(name)) window.__bannerSeen.cancelFor.push(name)
      }
    }, 25)
  })
  const banner = page.locator('.vd-move-progress')

  // ── (b) Cancel a move from the progress banner ─────────────────────────────
  await startMove(page, cancelFrom, cancelTo, CANCEL_OP)
  const cancelRow = banner.locator('.vd-move-progress-row', { hasText: `Moving ${CANCEL_NAME}:` })
  await cancelRow.waitFor({ state: 'visible', timeout: 20_000 })
  const cancelLabel = ((await cancelRow.locator('.vd-move-progress-label').textContent()) || '').trim()
  const cancelButton = cancelRow.getByRole('button', { name: 'Cancel', exact: true })
  assert('(b) progress banner shows the moving folder and a visible Cancel button',
    cancelLabel.startsWith(`Moving ${CANCEL_NAME}: `) && await cancelButton.isVisible(),
    `label=${JSON.stringify(cancelLabel)}`)
  await cancelButton.click()
  const cancelResult = await waitMove(page, CANCEL_OP, 30_000)
  assert('(b) Cancel returns the cancelled result',
    cancelResult?.cancelled === true && cancelResult?.error === 'Move cancelled.',
    `result=${JSON.stringify(cancelResult)}`)
  const bannerHidden = await waitFor('banner clears after cancel', async () => (await banner.count()) === 0, 10_000)
  assert('(b) progress banner clears after Cancel', bannerHidden === true)
  assert('(b) cancelled move keeps the source folder and all its files',
    fs.readdirSync(cancelFrom).length === FILE_COUNT,
    `files=${fs.readdirSync(cancelFrom).length}`)
  assert('(b) cancelled move leaves no destination folder', !fs.existsSync(cancelTo))
  assert('(b) cancelled move leaves no .pit-copy temp entry in the destination root',
    tempEntries(dstRoot).length === 0, `temps=${JSON.stringify(tempEntries(dstRoot))}`)
  const cancelPhases = await page.evaluate((op) => window.__moveEvents.filter((e) => e.operationId === op).map((e) => e.phase), CANCEL_OP)
  assert('(b) move progress reported copying and ended with cancelled',
    cancelPhases.includes('copying') && cancelPhases[cancelPhases.length - 1] === 'cancelled',
    `phases=${cancelPhases.join(',')}`)

  // ── (c) Complete a move with the banner and Cancel button shown ────────────
  await startMove(page, doneFrom, doneTo, DONE_OP)
  const doneRow = banner.locator('.vd-move-progress-row', { hasText: `Moving ${DONE_NAME}:` })
  await doneRow.waitFor({ state: 'visible', timeout: 20_000 })
  const doneLabel = ((await doneRow.locator('.vd-move-progress-label').textContent()) || '').trim()
  assert('(c) progress banner shows the moving folder and a visible Cancel button while copying',
    doneLabel.startsWith(`Moving ${DONE_NAME}: `) && await doneRow.getByRole('button', { name: 'Cancel', exact: true }).isVisible(),
    `label=${JSON.stringify(doneLabel)}`)
  const doneResult = await waitMove(page, DONE_OP, 180_000)
  assert('(c) move completes with success', doneResult?.success === true, `result=${JSON.stringify(doneResult)}`)
  const doneBannerHidden = await waitFor('banner clears after done', async () => (await banner.count()) === 0, 15_000)
  assert('(c) progress banner clears after the move completes', doneBannerHidden === true)
  assert('(c) move copies every file and byte to the destination on the other drive',
    fs.existsSync(doneTo) && fs.readdirSync(doneTo).length === FILE_COUNT && folderBytes(doneTo) === TOTAL_BYTES,
    `exists=${fs.existsSync(doneTo)} bytes=${fs.existsSync(doneTo) ? folderBytes(doneTo) : 0}/${TOTAL_BYTES}`)
  assert('(c) completed move removes the source folder', !fs.existsSync(doneFrom))
  assert('(c) completed move leaves no .pit-copy temp entry in the destination root',
    tempEntries(dstRoot).length === 0, `temps=${JSON.stringify(tempEntries(dstRoot))}`)
  const seen = await page.evaluate(() => window.__bannerSeen)
  const doneLabels = seen.labels.filter((text) => text.startsWith(`Moving ${DONE_NAME}: `))
  const percentPattern = new RegExp(`^\\d+% \\(\\d+\\/${FILE_COUNT} files\\)$`)
  assert('(c) banner showed percent and file counts during the copy',
    doneLabels.some((text) => percentPattern.test(text.replace(`Moving ${DONE_NAME}: `, ''))),
    `labels=${JSON.stringify(doneLabels)}`)
  assert('(c) banner showed Cancel for each moving folder',
    seen.cancelFor.includes(CANCEL_NAME) && seen.cancelFor.includes(DONE_NAME),
    `cancelFor=${JSON.stringify(seen.cancelFor)}`)
  const doneEvents = await page.evaluate((op) => window.__moveEvents.filter((e) => e.operationId === op), DONE_OP)
  assert('(c) move progress reported copied bytes and ended with done',
    doneEvents.some((e) => e.phase === 'copying' && e.bytesCopied > 0 && e.totalBytes === TOTAL_BYTES)
      && doneEvents[doneEvents.length - 1]?.phase === 'done',
    `phases=${[...new Set(doneEvents.map((e) => e.phase))].join(',')}`)
} catch (error) {
  check('smoke run completed without throwing', false, error instanceof Error ? error.message : String(error))
} finally {
  await stopApp(app)
  for (const dir of [srcRoot, dstRoot, profileBase]) {
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const failed = results.filter((item) => !item.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length) process.exitCode = 1
