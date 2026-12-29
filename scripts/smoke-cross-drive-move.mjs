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
 * once cancelled with the banner Cancel button, once completed. It also checks
 * that a move to an existing destination folder name fails cleanly, that a
 * move cancelled while scanning keeps the source and leaves no temp entry, and
 * that replacing an existing destination file asks first and follows both the
 * Cancel and the Replace answer. The QA replace dialog answer comes from
 * `VD_AGENT_QA_REPLACE_SEQUENCE` so the native dialog does not block.
 * No network calls leave the machine.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MIN_FREE_BYTES, MOVE_FILE_COUNT, MOVE_TOTAL_BYTES, bannerFor, bannerRow, bannerSeen, cancelButton,
  folderBytes, freeBytes, launchApp, makeBigFolder, moveEvents, movePhases, removeDir, startMove,
  stopApp, tempEntries, waitBannerHidden, waitFor, waitMove, watchMoves, writeSmokeSettings,
} from './smoke-electron-helpers.mjs'

const CANCEL_NAME = 'big-move-cancelled'
const DONE_NAME = 'big-move-done'
const CANCEL_OP = 'smoke-cross-drive-cancel'
const DONE_OP = 'smoke-cross-drive-done'
const SCAN_CANCEL_NAME = 'scan-cancel'
const SCAN_CANCEL_OP = 'smoke-cross-drive-scan-cancel'
const SCAN_FILE_COUNT = 6000

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
}
function assert(name, ok, detail = '') {
  check(name, ok, detail)
  if (!ok) throw new Error(`Assertion failed: ${name}${detail ? ` (${detail})` : ''}`)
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
  writeSmokeSettings(userData, srcRootPath)
}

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

  const launched = await launchApp(userData, { VD_AGENT_QA_REPLACE_SEQUENCE: 'cancel,replace' })
  app = launched.app
  const page = launched.page

  // ── (a) App loads both roots on different drives ───────────────────────────
  const roots = await waitFor(async () => {
    const snapshot = await page.evaluate(() => window.api.workspaceGet())
    const list = snapshot?.workspace?.roots || []
    return list.length === 2 ? list : null
  }, 15_000)
  assert('(a) app starts with two workspace roots on different drives',
    Array.isArray(roots) && path.parse(roots[0].path).root.toLowerCase() !== path.parse(roots[1].path).root.toLowerCase(),
    `roots=${(roots || []).map((r) => r.path).join(', ')}`)

  await watchMoves(page)
  const banner = bannerFor(page)

  // ── (b) Cancel a move from the progress banner ─────────────────────────────
  await startMove(page, cancelFrom, cancelTo, CANCEL_OP)
  const cancelRow = bannerRow(banner, CANCEL_NAME)
  await cancelRow.waitFor({ state: 'visible', timeout: 20_000 })
  const cancelLabel = ((await cancelRow.locator('.vd-move-progress-label').textContent()) || '').trim()
  const cancelBtn = cancelButton(cancelRow)
  assert('(b) progress banner shows the moving folder and a visible Cancel button',
    cancelLabel.startsWith(`Moving ${CANCEL_NAME}: `) && await cancelBtn.isVisible(),
    `label=${JSON.stringify(cancelLabel)}`)
  await cancelBtn.click()
  const cancelResult = await waitMove(page, CANCEL_OP, 30_000)
  assert('(b) Cancel returns the cancelled result',
    cancelResult?.cancelled === true && cancelResult?.error === 'Move cancelled.',
    `result=${JSON.stringify(cancelResult)}`)
  assert('(b) progress banner clears after Cancel', await waitBannerHidden(banner, 10_000))
  assert('(b) cancelled move keeps the source folder and all its files',
    fs.readdirSync(cancelFrom).length === MOVE_FILE_COUNT,
    `files=${fs.readdirSync(cancelFrom).length}`)
  assert('(b) cancelled move leaves no destination folder', !fs.existsSync(cancelTo))
  assert('(b) cancelled move leaves no .pit-copy temp entry in the destination root',
    tempEntries(dstRoot).length === 0, `temps=${JSON.stringify(tempEntries(dstRoot))}`)
  const cancelPhases = await movePhases(page, CANCEL_OP)
  assert('(b) move progress reported copying and ended with cancelled',
    cancelPhases.includes('copying') && cancelPhases[cancelPhases.length - 1] === 'cancelled',
    `phases=${cancelPhases.join(',')}`)

  // ── (c) Complete a move with the banner and Cancel button shown ────────────
  await startMove(page, doneFrom, doneTo, DONE_OP)
  const doneRow = bannerRow(banner, DONE_NAME)
  await doneRow.waitFor({ state: 'visible', timeout: 20_000 })
  const doneLabel = ((await doneRow.locator('.vd-move-progress-label').textContent()) || '').trim()
  assert('(c) progress banner shows the moving folder and a visible Cancel button while copying',
    doneLabel.startsWith(`Moving ${DONE_NAME}: `) && await cancelButton(doneRow).isVisible(),
    `label=${JSON.stringify(doneLabel)}`)
  const doneResult = await waitMove(page, DONE_OP, 180_000)
  assert('(c) move completes with success', doneResult?.success === true, `result=${JSON.stringify(doneResult)}`)
  assert('(c) progress banner clears after the move completes', await waitBannerHidden(banner, 15_000))
  assert('(c) move copies every file and byte to the destination on the other drive',
    fs.existsSync(doneTo) && fs.readdirSync(doneTo).length === MOVE_FILE_COUNT && folderBytes(doneTo) === MOVE_TOTAL_BYTES,
    `exists=${fs.existsSync(doneTo)} bytes=${fs.existsSync(doneTo) ? folderBytes(doneTo) : 0}/${MOVE_TOTAL_BYTES}`)
  assert('(c) completed move removes the source folder', !fs.existsSync(doneFrom))
  assert('(c) completed move leaves no .pit-copy temp entry in the destination root',
    tempEntries(dstRoot).length === 0, `temps=${JSON.stringify(tempEntries(dstRoot))}`)
  const seen = await bannerSeen(page)
  const doneLabels = seen.labels.filter((text) => text.startsWith(`Moving ${DONE_NAME}: `))
  const percentPattern = new RegExp(`^\\d+% \\(\\d+\\/${MOVE_FILE_COUNT} files\\)$`)
  assert('(c) banner showed percent and file counts during the copy',
    doneLabels.some((text) => percentPattern.test(text.replace(`Moving ${DONE_NAME}: `, ''))),
    `labels=${JSON.stringify(doneLabels)}`)
  assert('(c) banner showed Cancel for each moving folder',
    seen.cancelFor.includes(CANCEL_NAME) && seen.cancelFor.includes(DONE_NAME),
    `cancelFor=${JSON.stringify(seen.cancelFor)}`)
  const doneEvents = await moveEvents(page, DONE_OP)
  assert('(c) move progress reported copied bytes and ended with done',
    doneEvents.some((e) => e.phase === 'copying' && e.bytesCopied > 0 && e.totalBytes === MOVE_TOTAL_BYTES)
      && doneEvents[doneEvents.length - 1]?.phase === 'done',
    `phases=${[...new Set(doneEvents.map((e) => e.phase))].join(',')}`)

  // ── (d) Move a folder to a destination name that already exists ────────────
  const existsFrom = path.join(srcRoot, 'move-dest-exists')
  const existsTo = path.join(dstRoot, 'move-dest-exists')
  fs.mkdirSync(existsFrom)
  fs.writeFileSync(path.join(existsFrom, 'from-source.txt'), 'source')
  fs.mkdirSync(existsTo)
  fs.writeFileSync(path.join(existsTo, 'keep.txt'), 'keep')
  await startMove(page, existsFrom, existsTo, 'smoke-cross-drive-exists')
  const existsResult = await waitMove(page, 'smoke-cross-drive-exists', 30_000)
  assert('(d) move to an existing destination name fails cleanly and keeps both folders',
    typeof existsResult?.error === 'string' && existsResult.error.includes('destination already exists')
      && existsResult?.success !== true
      && fs.readdirSync(existsFrom).join(',') === 'from-source.txt'
      && fs.readFileSync(path.join(existsFrom, 'from-source.txt'), 'utf-8') === 'source'
      && fs.readdirSync(existsTo).join(',') === 'keep.txt'
      && fs.readFileSync(path.join(existsTo, 'keep.txt'), 'utf-8') === 'keep',
    `result=${JSON.stringify(existsResult)}`)
  const existsPhases = await movePhases(page, 'smoke-cross-drive-exists')
  assert('(d) failed move reports error, clears the banner and leaves no .pit-copy temp entry',
    await waitBannerHidden(banner, 10_000) && existsPhases[existsPhases.length - 1] === 'error'
      && tempEntries(dstRoot).length === 0,
    `phases=${existsPhases.join(',')} temps=${JSON.stringify(tempEntries(dstRoot))}`)

  // ── (e) Cancel a move during scanning ──────────────────────────────────────
  const scanFrom = path.join(srcRoot, SCAN_CANCEL_NAME)
  const scanTo = path.join(dstRoot, SCAN_CANCEL_NAME)
  fs.mkdirSync(scanFrom)
  for (let index = 0; index < SCAN_FILE_COUNT; index++) {
    fs.writeFileSync(path.join(scanFrom, `file-${String(index).padStart(4, '0')}.txt`), 'x')
  }
  await page.evaluate((op) => {
    window.__scanCancel = { requested: false, accepted: null }
    window.__stopScanCancel = window.api.onRenameProgress((progress) => {
      if (window.__scanCancel.requested || progress.operationId !== op || progress.phase !== 'scanning') return
      window.__scanCancel.requested = true
      window.api.cancelRename(op).then((result) => { window.__scanCancel.accepted = result })
    })
  }, SCAN_CANCEL_OP)
  await startMove(page, scanFrom, scanTo, SCAN_CANCEL_OP)
  const [scanResult, scanCancel] = await Promise.all([
    waitMove(page, SCAN_CANCEL_OP, 30_000),
    waitFor(async () => {
      const state = await page.evaluate(() => window.__scanCancel)
      return state?.requested && state.accepted ? state : null
    }, 5000),
  ])
  await page.evaluate(() => window.__stopScanCancel?.())
  assert('(e) Cancel during scanning returns the cancelled result',
    scanResult?.cancelled === true && scanResult?.error === 'Move cancelled.'
      && scanCancel?.accepted?.success === true,
    `result=${JSON.stringify(scanResult)} cancel=${JSON.stringify(scanCancel)}`)
  const scanSourceFiles = fs.existsSync(scanFrom) ? fs.readdirSync(scanFrom).length : 0
  assert('(e) scanning cancel keeps the source folder and leaves no destination folder or .pit-copy temp entry',
    scanSourceFiles === SCAN_FILE_COUNT && !fs.existsSync(scanTo) && tempEntries(dstRoot).length === 0,
    `source=${scanSourceFiles}/${SCAN_FILE_COUNT} temps=${JSON.stringify(tempEntries(dstRoot))}`)
  const scanPhases = await movePhases(page, SCAN_CANCEL_OP)
  assert('(e) scanning cancel ended before copying',
    scanPhases.includes('scanning') && scanPhases[scanPhases.length - 1] === 'cancelled'
      && !scanPhases.includes('copying') && !scanPhases.includes('finalizing'),
    `phases=${scanPhases.join(',')}`)
  assert('(e) progress banner clears after scanning cancel', await waitBannerHidden(banner, 10_000))

  // ── (f) Confirm before a cross-drive file move replaces an existing file ───
  const replaceFromDecline = path.join(srcRoot, 'confirm-decline.txt')
  const replaceFromAccept = path.join(srcRoot, 'confirm-accept.txt')
  const replaceTo = path.join(dstRoot, 'replace-target.txt')
  const DECLINE_OP = 'smoke-cross-drive-replace-decline'
  const ACCEPT_OP = 'smoke-cross-drive-replace-accept'
  fs.writeFileSync(replaceFromDecline, 'new payload')
  fs.writeFileSync(replaceTo, 'old payload')
  await startMove(page, replaceFromDecline, replaceTo, DECLINE_OP)
  const declineResult = await waitMove(page, DECLINE_OP, 30_000)
  assert('(f) declined replace keeps the source and the existing destination and returns cancelled',
    declineResult?.cancelled === true && declineResult?.error === 'Move cancelled.'
      && fs.existsSync(replaceFromDecline) && fs.readFileSync(replaceFromDecline, 'utf-8') === 'new payload'
      && fs.readFileSync(replaceTo, 'utf-8') === 'old payload'
      && tempEntries(dstRoot).length === 0,
    `result=${JSON.stringify(declineResult)} temps=${JSON.stringify(tempEntries(dstRoot))}`)
  assert('(f) progress banner clears after the declined replace', await waitBannerHidden(banner, 10_000))
  const declinePhases = await movePhases(page, DECLINE_OP)
  assert('(f) declined replace reported no copying phase',
    !declinePhases.includes('copying') && declinePhases[declinePhases.length - 1] === 'cancelled',
    `phases=${declinePhases.join(',')}`)

  fs.writeFileSync(replaceFromAccept, 'new payload')
  await startMove(page, replaceFromAccept, replaceTo, ACCEPT_OP)
  const acceptResult = await waitMove(page, ACCEPT_OP, 30_000)
  assert('(f) accepted replace overwrites the destination, removes the source and leaves no temp entry',
    acceptResult?.success === true
      && !fs.existsSync(replaceFromAccept)
      && fs.existsSync(replaceTo) && fs.readFileSync(replaceTo, 'utf-8') === 'new payload'
      && tempEntries(dstRoot).length === 0,
    `result=${JSON.stringify(acceptResult)} temps=${JSON.stringify(tempEntries(dstRoot))}`)
  assert('(f) progress banner clears after the accepted replace', await waitBannerHidden(banner, 10_000))
} catch (error) {
  check('smoke run completed without throwing', false, error instanceof Error ? error.message : String(error))
} finally {
  await stopApp(app)
  for (const dir of [srcRoot, dstRoot, profileBase]) await removeDir(dir)
}

const failed = results.filter((item) => !item.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length) process.exitCode = 1
