/**
 * Shared helpers for local Electron smoke scripts (#92).
 * Launch, stop, wait, cross-drive move, and move progress banner helpers.
 * Not part of CI and not part of `npm run smoke`.
 */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electronPath = createRequire(import.meta.url)('electron')
const env = Object.fromEntries(
  ['PATH', 'SystemRoot', 'WINDIR', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'USERPROFILE']
    .map((key) => [key, process.env[key]])
    .filter(([, value]) => value),
)
Object.assign(env, { VD_AGENT_DISABLE_ENV_IMPORT: '1', VD_AGENT_QA_DIALOGS: '1' })

export const MIN_FREE_BYTES = 4 * 1024 * 1024 * 1024
export const MOVE_FILE_COUNT = 16
const MOVE_FILE_BYTES = 64 * 1024 * 1024
export const MOVE_TOTAL_BYTES = MOVE_FILE_COUNT * MOVE_FILE_BYTES

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function removeDir(dir) {
  if (!dir) return
  const removed = await waitFor(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      return !fs.existsSync(dir)
    } catch {
      return false
    }
  }, 10_000)
  if (!removed) {
    console.log(`WARN  could not remove temp folder: ${dir}`)
    process.exitCode = 1
  }
}

export function freeBytes(dir) {
  try {
    const stat = fs.statfsSync(dir)
    return Number(stat.bavail) * Number(stat.bsize)
  } catch {
    return 0
  }
}

export function writeSmokeSettings(userData, workspacePath) {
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
    workspacePath,
    teamMode: 'off',
    memoryEnabled: false,
    autoVerifyFix: false,
    workspaceRulesEnabled: false,
    modelCompareEnabled: false,
  }, null, 2))
}

export async function launchApp(userData, extraEnv = {}) {
  const launched = await electron.launch({
    executablePath: electronPath,
    args: ['.', '--vd-qa-dialogs', `--user-data-dir=${userData}`],
    cwd: projectRoot,
    env: { ...env, ...extraEnv },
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

export async function stopApp(target) {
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

export async function waitFor(predicate, timeoutMs = 15_000) {
  const start = Date.now()
  let last
  while (Date.now() - start < timeoutMs) {
    try { last = await predicate() } catch { last = undefined }
    if (last) return last
    await sleep(100)
  }
  return last
}

export function makeBigFolder(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const chunk = Buffer.alloc(MOVE_FILE_BYTES, 0x5a)
  for (let index = 0; index < MOVE_FILE_COUNT; index++) {
    fs.writeFileSync(path.join(dir, `part-${String(index).padStart(2, '0')}.bin`), chunk)
  }
}
export const folderBytes = (dir) => fs.readdirSync(dir).reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0)
export const tempEntries = (dir) => fs.readdirSync(dir).filter((name) => name.startsWith('.pit-copy-'))

/** Start recording move progress events, banner labels, Cancel buttons, and move promises on a page. */
export async function watchMoves(page) {
  await page.evaluate(() => {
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
}
export const bannerFor = (page) => page.locator('.vd-move-progress')
export const bannerRow = (banner, name) => banner.locator('.vd-move-progress-row', { hasText: `Moving ${name}:` })
export const cancelButton = (row) => row.getByRole('button', { name: 'Cancel', exact: true })
export const bannerSeen = (page) => page.evaluate(() => window.__bannerSeen)
export const waitBannerHidden = (banner, timeoutMs = 10_000) =>
  waitFor(async () => !(await banner.isVisible()), timeoutMs).then((hidden) => hidden === true)

export const startMove = (page, from, to, op) => page.evaluate(({ from, to, op }) => {
  window.__movePromises[op] = window.api.rename(from, to, op)
}, { from, to, op })
export const waitMove = (page, op, timeoutMs) => page.evaluate(({ op, timeoutMs }) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve({ timeout: true }), timeoutMs)
  window.__movePromises[op].then(
    (result) => { clearTimeout(timer); resolve(result) },
    (error) => { clearTimeout(timer); resolve({ error: String(error) }) },
  )
}), { op, timeoutMs })
export const moveEvents = (page, op) => page.evaluate((op) => window.__moveEvents.filter((e) => e.operationId === op), op)
export const movePhases = async (page, op) => (await moveEvents(page, op)).map((e) => e.phase)
