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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MIN_FREE_BYTES, MOVE_FILE_COUNT, MOVE_TOTAL_BYTES, bannerFor, bannerRow, bannerSeen, cancelButton,
  folderBytes, freeBytes, launchApp as launchElectronApp, makeBigFolder, moveEvents, movePhases, removeDir,
  sleep, startMove, stopApp, tempEntries, waitBannerHidden, waitFor, waitMove, watchMoves,
  writeSmokeSettings,
} from './smoke-electron-helpers.mjs'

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
writeSmokeSettings(userData, alpha)
const workspaceFile = path.join(userData, 'workspace.json')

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
const launchApp = () => launchElectronApp(userData)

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
  const legacyTree = await waitFor(async () => {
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
  const twoRoots = await waitFor(async () => {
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
  const twoRootTree = await waitFor(async () => {
    const names = await treeRootNames(codePage)
    return names.includes('alpha') && names.includes('beta') ? names : null
  }, 10_000)
  assert('(b) file tree shows both roots as top nodes with their names',
    Array.isArray(twoRootTree) && twoRootTree.includes('alpha') && twoRootTree.includes('beta'),
    `tree=${JSON.stringify(twoRootTree)}`)
  const treeFiles = await waitFor(async () => {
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
  const readBeta = await mainPage.evaluate(({ alphaPath, file }) => window.api.toolExecute({
    name: 'read_file', args: { path: file }, workspace: alphaPath, sessionId: 'smoke-multi-root',
  }), { alphaPath: alpha, file: path.join(beta, 'b.md') })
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
  const restored = await waitFor(async () => {
    const snapshot = await workspaceGet(mainPage)
    const roots = snapshot?.workspace?.roots || []
    return roots.length === 2 ? roots : null
  }, 12_000)
  const restoredTree = await waitFor(async () => {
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
    await watchMoves(mainPage)
    const banner = bannerFor(mainPage)

    await startMove(mainPage, cancelFrom, cancelTo, 'smoke-multi-root-cancel')
    const cancelRow = bannerRow(banner, cancelName)
    await cancelRow.waitFor({ state: 'visible', timeout: 20_000 })
    const cancelLabel = ((await cancelRow.locator('.vd-move-progress-label').textContent()) || '').trim()
    const cancelBtn = cancelButton(cancelRow)
    assert('(f) progress banner shows the moving folder and a visible Cancel button',
      cancelLabel.startsWith(`Moving ${cancelName}: `) && await cancelBtn.isVisible(), `label=${JSON.stringify(cancelLabel)}`)
    await cancelBtn.click()
    const cancelResult = await waitMove(mainPage, 'smoke-multi-root-cancel', 30_000)
    assert('(f) Cancel returns the cancelled result',
      cancelResult?.cancelled === true && cancelResult?.error === 'Move cancelled.', `result=${JSON.stringify(cancelResult)}`)
    assert('(f) progress banner clears after Cancel', await waitBannerHidden(banner, 10_000))
    assert('(f) cancelled move keeps the source files and leaves no destination folder or temp entry',
      fs.readdirSync(cancelFrom).length === MOVE_FILE_COUNT && !fs.existsSync(cancelTo) && tempEntries(beta).length === 0,
      `files=${fs.readdirSync(cancelFrom).length} temps=${JSON.stringify(tempEntries(beta))}`)
    const cancelPhases = await movePhases(mainPage, 'smoke-multi-root-cancel')
    assert('(f) cancelled move reported copying and ended with cancelled',
      cancelPhases.includes('copying') && cancelPhases[cancelPhases.length - 1] === 'cancelled', `phases=${cancelPhases.join(',')}`)

    await startMove(mainPage, doneFrom, doneTo, 'smoke-multi-root-done')
    const doneRow = bannerRow(banner, doneName)
    await doneRow.waitFor({ state: 'visible', timeout: 20_000 })
    assert('(f) progress banner shows Cancel while the move copies',
      await cancelButton(doneRow).isVisible())
    const doneResult = await waitMove(mainPage, 'smoke-multi-root-done', 180_000)
    assert('(f) cross-drive move completes with success', doneResult?.success === true, `result=${JSON.stringify(doneResult)}`)
    assert('(f) progress banner clears after the move completes', await waitBannerHidden(banner, 15_000))
    assert('(f) completed move copies all files and bytes across drives and removes the source',
      fs.existsSync(doneTo) && fs.readdirSync(doneTo).length === MOVE_FILE_COUNT && folderBytes(doneTo) === MOVE_TOTAL_BYTES
        && !fs.existsSync(doneFrom) && tempEntries(beta).length === 0,
      `files=${fs.existsSync(doneTo) ? fs.readdirSync(doneTo).length : 0} bytes=${fs.existsSync(doneTo) ? folderBytes(doneTo) : 0}/${MOVE_TOTAL_BYTES}`)
    const seen = await bannerSeen(mainPage)
    const doneLabels = seen.labels.filter((text) => text.startsWith(`Moving ${doneName}: `))
    const percentPattern = new RegExp(`^\\d+% \\(\\d+\\/${MOVE_FILE_COUNT} files\\)$`)
    assert('(f) banner showed percent, file counts and Cancel for the moving folder',
      doneLabels.some((text) => percentPattern.test(text.replace(`Moving ${doneName}: `, '')))
        && seen.cancelFor.includes(cancelName) && seen.cancelFor.includes(doneName),
      `labels=${JSON.stringify(doneLabels.slice(-2))} cancelFor=${JSON.stringify(seen.cancelFor)}`)
    const doneEvents = await moveEvents(mainPage, 'smoke-multi-root-done')
    assert('(f) move progress reported copied bytes and ended with done',
      doneEvents.some((e) => e.phase === 'copying' && e.bytesCopied > 0 && e.totalBytes === MOVE_TOTAL_BYTES)
        && doneEvents[doneEvents.length - 1]?.phase === 'done',
      `phases=${[...new Set(doneEvents.map((e) => e.phase))].join(',')}`)

    const existsName = 'move-dest-exists'
    const existsFrom = path.join(alpha, existsName)
    const existsTo = path.join(beta, existsName)
    fs.mkdirSync(existsFrom)
    fs.writeFileSync(path.join(existsFrom, 'from-source.txt'), 'source')
    fs.mkdirSync(existsTo)
    fs.writeFileSync(path.join(existsTo, 'keep.txt'), 'keep')
    await startMove(mainPage, existsFrom, existsTo, 'smoke-multi-root-exists')
    const existsResult = await waitMove(mainPage, 'smoke-multi-root-exists', 30_000)
    assert('(f) move to an existing destination name fails cleanly and keeps both folders',
      typeof existsResult?.error === 'string' && existsResult.error.includes('destination already exists')
        && fs.readdirSync(existsFrom).join(',') === 'from-source.txt'
        && fs.readFileSync(path.join(existsFrom, 'from-source.txt'), 'utf-8') === 'source'
        && fs.readdirSync(existsTo).join(',') === 'keep.txt'
        && fs.readFileSync(path.join(existsTo, 'keep.txt'), 'utf-8') === 'keep'
        && tempEntries(beta).length === 0,
      `result=${JSON.stringify(existsResult)} temps=${JSON.stringify(tempEntries(beta))}`)
    const existsPhases = await movePhases(mainPage, 'smoke-multi-root-exists')
    assert('(f) failed move reports error and clears the banner',
      await waitBannerHidden(banner, 10_000) && existsPhases[existsPhases.length - 1] === 'error',
      `phases=${existsPhases.join(',')}`)
  }

  // ── (g) Remove root 2; its paths are refused afterwards ────────────────────
  await codePage.getByRole('button', { name: 'Remove beta from workspace', exact: true }).click()
  const afterRemove = await waitFor(async () => {
    const snapshot = await workspaceGet(mainPage)
    const roots = snapshot?.workspace?.roots || []
    return roots.length === 1 ? roots : null
  }, 10_000)
  assert('(g) removing root 2 leaves only the primary root', Array.isArray(afterRemove) && afterRemove.length === 1, `roots=${JSON.stringify((afterRemove || []).map((r) => r.name))}`)
  const treeAfterRemove = await waitFor(async () => {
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
  for (const dir of new Set([tempRoot, betaParent])) await removeDir(dir)
}

const failed = results.filter((item) => !item.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length) process.exitCode = 1
