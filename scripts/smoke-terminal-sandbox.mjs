/**
 * Local-only real-app check for the integrated terminal sandbox (#96).
 * Not part of CI and not part of `npm run smoke`.
 *
 *   npm.cmd run build
 *   node scripts/smoke-terminal-sandbox.mjs
 *
 * Launches the built Electron app with an isolated profile and drives the real
 * terminal:create/terminal:write/terminal:kill IPC channels.
 * (a) setting off -> legacy shell unchanged, no banner.
 * (b) setting auto -> reports the real detected backend from terminalSandbox:info.
 * (c) if an isolated backend (Docker / bubblewrap / WSL+bubblewrap / sandbox-exec)
 *     is detected -> the shell starts in the primary root mount, cannot read a file
 *     outside the workspace, and `env` hides filtered secrets. Otherwise prints
 *     SKIPPED with the reason and marks nothing as passed.
 * (d) two workspace roots: both roots are mounted under /workspace, the second
 *     root's file is visible, and cwd is the primary root mount even when the
 *     renderer cwd is HOME.
 * (e) missing Docker image (test seam): the banner names alpine:3.20, the shell
 *     is the legacy shell, and nothing is pulled.
 * (f) missing primary workspace folder: a visible "Workspace folder not found"
 *     banner names the missing folder and the existing fallback root, and the
 *     unsandboxed shell still opens in that fallback root. When Docker and the
 *     sandbox image are available, a sandboxed branch checks that the banner
 *     names the second root's mount path.
 * (g) remove the primary workspace root while a terminal tab is open: the
 *     workspace notice banner appears for the removed root and stays visible.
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
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-term-sandbox-smoke-'))
const userData = path.join(tempRoot, 'user-data')
const workspace = path.join(tempRoot, 'workspace')
const workspaceB = path.join(tempRoot, 'workspace-b')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(workspace, { recursive: true })
fs.mkdirSync(workspaceB, { recursive: true })
fs.writeFileSync(path.join(workspace, 'README.md'), '# Terminal sandbox fixture workspace\n')
const SECOND_MARKER = 'PIT_SECOND_ROOT_MARKER_96'
fs.writeFileSync(path.join(workspaceB, 'second-root.txt'), `${SECOND_MARKER}\n`)
const OUTSIDE_MARKER = 'PIT_OUTSIDE_SECRET_MARKER_96'
fs.writeFileSync(path.join(tempRoot, 'outside-secret.txt'), `${OUTSIDE_MARKER}\n`)
const SECRET_VALUE = 'pit-smoke-secret-value-96'
const SAFE_VALUE = 'pit-smoke-safe-value-96'

// Two-root workspace record loaded by the main-process workspace store (#92).
fs.writeFileSync(path.join(userData, 'workspace.json'), JSON.stringify({
  schemaVersion: 1,
  workspace: {
    id: 'ws-smoke-two-roots',
    primaryRootId: 'root-1',
    roots: [
      { id: 'root-1', path: workspace, name: path.basename(workspace) },
      { id: 'root-2', path: workspaceB, name: path.basename(workspaceB) },
    ],
  },
}, null, 2))
fs.writeFileSync(path.join(userData, 'recent-workspaces.json'), JSON.stringify({ version: 1, paths: [workspace, workspaceB] }, null, 2))
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  providers: [{
    id: 'ollama', name: 'Ollama (Local)', apiKey: 'ollama', baseUrl: 'http://127.0.0.1:9/v1', model: 'mock-model', freeTier: true,
  }],
  activeProvider: 'ollama',
  workspacePath: workspace,
  teamMode: 'off',
  memoryEnabled: false,
  autoVerifyFix: false,
  workspaceRulesEnabled: false,
  terminalSandbox: 'off',
  terminalFilterEnv: false,
}, null, 2))

const electronPath = createRequire(import.meta.url)('electron')
const env = Object.fromEntries(
  ['PATH', 'SystemRoot', 'WINDIR', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'USERPROFILE']
    .map((key) => [key, process.env[key]])
    .filter(([, value]) => value),
)
Object.assign(env, {
  VD_AGENT_DISABLE_ENV_IMPORT: '1',
  VD_AGENT_QA_DIALOGS: '1',
  PIT_SMOKE_OPENAI_API_KEY: SECRET_VALUE,
  PIT_SMOKE_SAFE_VALUE: SAFE_VALUE,
})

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

let launched = null
let failed = false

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

async function launchApp(extraEnv = {}) {
  const app = await electron.launch({
    executablePath: electronPath,
    args: ['.', '--vd-qa-dialogs', `--user-data-dir=${userData}`],
    cwd: root,
    env: { ...env, ...extraEnv },
  })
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
  await page.waitForFunction(() => typeof window.api?.terminalCreate === 'function' && typeof window.api?.terminalSandboxInfo === 'function', undefined, { timeout: 15_000 })
  return { app, page }
}

async function main() {
  const initial = await launchApp()
  launched = initial.app
  const page = initial.page

  // ── (a) off = unchanged shell, no banner ──
  const offInfo = await page.evaluate(() => window.api.terminalSandboxInfo())
  assert('off: default setting is off', offInfo.setting === 'off', `setting=${offInfo.setting}`)
  const offProbe = await page.evaluate(async ({ workspace }) => {
    const termId = 'smoke-off'
    const chunks = []
    window.api.onTerminalData((id, data) => { if (id === termId) chunks.push(data) })
    const created = await window.api.terminalCreate(termId, workspace)
    await window.api.terminalWrite(termId, 'echo PIT_TERM_OFF_MARKER\r')
    const start = Date.now()
    while (Date.now() - start < 20_000 && !chunks.join('').includes('PIT_TERM_OFF_MARKER')) await new Promise((r) => setTimeout(r, 100))
    await new Promise((r) => setTimeout(r, 300))
    try { await window.api.terminalKill(termId) } catch {}
    return { created, output: chunks.join('') }
  }, { workspace })
  assert('off: terminal:create succeeds without sandbox', offProbe.created.success === true && offProbe.created.sandbox?.requested === false && offProbe.created.sandbox?.isolated === false && !offProbe.created.sandbox?.banner, JSON.stringify(offProbe.created.sandbox))
  assert('off: shell echoes marker (legacy shell works)', offProbe.output.includes('PIT_TERM_OFF_MARKER'))
  assert('off: no "Not sandboxed" banner', !offProbe.output.includes('Not sandboxed'))

  // ── (b) auto reports the real detected backend ──
  const autoInfo = await page.evaluate(async () => {
    const current = await window.api.loadSettings()
    const saved = await window.api.saveSettings({ ...current, terminalSandbox: 'auto' })
    if (saved && saved.error) throw new Error(saved.error)
    return window.api.terminalSandboxInfo()
  })
  assert('auto: setting saved and reported', autoInfo.setting === 'auto', `setting=${autoInfo.setting}`)
  const knownBackends = ['docker', 'bubblewrap', 'wsl-bwrap', 'sandbox-exec', 'windows-job-object', 'none']
  assert('auto: info reports a real detected backend', knownBackends.includes(autoInfo.detected?.backend), `detected=${JSON.stringify(autoInfo.detected)}`)
  assert('auto: info lists available backends', Array.isArray(autoInfo.available), JSON.stringify(autoInfo.available))
  const autoProbe = await page.evaluate(async ({ workspace }) => {
    const termId = 'smoke-auto'
    const chunks = []
    window.api.onTerminalData((id, data) => { if (id === termId) chunks.push(data) })
    const created = await window.api.terminalCreate(termId, workspace)
    await window.api.terminalWrite(termId, 'echo PIT_TERM_AUTO_MARKER\r')
    const start = Date.now()
    while (Date.now() - start < 20_000 && !chunks.join('').includes('PIT_TERM_AUTO_MARKER')) await new Promise((r) => setTimeout(r, 100))
    await new Promise((r) => setTimeout(r, 300))
    try { await window.api.terminalKill(termId) } catch {}
    return { created, output: chunks.join('') }
  }, { workspace })
  const autoSandbox = autoProbe.created.sandbox
  assert('auto: create reports the same detected backend as info', autoSandbox?.requested === true && autoSandbox?.backend === autoInfo.detected.backend, `create=${JSON.stringify(autoSandbox)} detected=${autoInfo.detected.backend}`)
  assert('auto: isolation claim matches detection', autoSandbox?.isolated === (autoInfo.detected.isolated === true), `isolated=${autoSandbox?.isolated}`)
  if (!autoSandbox.isolated) {
    assert('auto: unisolated fallback shows visible "Not sandboxed: <reason>" banner', typeof autoSandbox.banner === 'string' && autoSandbox.banner.startsWith('Not sandboxed: ') && autoSandbox.banner.length > 'Not sandboxed: '.length, autoSandbox.banner)
    assert('auto: unisolated shell still works', autoProbe.output.includes('PIT_TERM_AUTO_MARKER'))
  } else {
    assert('auto: isolated shell has no Not sandboxed banner', !autoSandbox.banner, String(autoSandbox.banner))
    assert('auto: isolated shell echoes marker', autoProbe.output.includes('PIT_TERM_AUTO_MARKER'))
  }

  // ── (c) isolation + two-root mount probes only when a real isolated backend is detected ──
  const primaryName = path.basename(workspace)
  const secondName = path.basename(workspaceB)
  if (autoInfo.detected.isolated !== true) {
    console.log(`SKIPPED  isolation and two-root mount probes: no isolated terminal sandbox backend on this machine (detected=${autoInfo.detected.backend}; available=[${autoInfo.available.join(', ')}]). Install Docker with alpine:3.20 or (Windows) WSL with bubblewrap to run it.`)
  } else {
    const isoProbe = await page.evaluate(async ({ workspace }) => {
      const termId = 'smoke-isolated'
      const chunks = []
      window.api.onTerminalData((id, data) => { if (id === termId) chunks.push(data) })
      const created = await window.api.terminalCreate(termId, workspace)
      const command = "printf '\\nPIT_ENV_START\\n'; env; printf '\\nPIT_ENV_END\\n'; printf 'PIT_PWD='; pwd; printf '\\nPIT_OUTSIDE_START\\n'; cat /workspace/../outside-secret.txt 2>&1; cat ../outside-secret.txt 2>&1; printf '\\nPIT_OUTSIDE_END\\n'; printf '\\nPIT_DONE\\n'\r"
      await window.api.terminalWrite(termId, command)
      const start = Date.now()
      while (Date.now() - start < 25_000 && !chunks.join('').includes('PIT_DONE')) await new Promise((r) => setTimeout(r, 100))
      await new Promise((r) => setTimeout(r, 300))
      try { await window.api.terminalKill(termId) } catch {}
      return { created, output: chunks.join('') }
    }, { workspace })
    const out = isoProbe.output
    assert('isolated: shell reachable', out.includes('PIT_DONE'), out.slice(-400))
    const envBlock = out.split('PIT_ENV_START').pop().split('PIT_ENV_END')[0]
    assert('isolated: env hides filtered secret value', !envBlock.includes(SECRET_VALUE))
    assert('isolated: env has no filtered secret keys', !/^(PIT_SMOKE_OPENAI_API_KEY|.*(?:token|secret|password|api[_-]?key|credential).*)=/im.test(envBlock))
    if (isoProbe.created.sandbox?.backend !== 'docker') {
      // Docker CLI does not forward host env vars into the container; bwrap/WSL/sandbox-exec do.
      assert('isolated: env keeps non-secret variables', envBlock.includes(`PIT_SMOKE_SAFE_VALUE=${SAFE_VALUE}`), 'PIT_SMOKE_SAFE_VALUE present')
    }
    if (isoProbe.created.sandbox?.backend === 'docker' && process.platform !== 'darwin') {
      try {
        const left = execSync('docker ps -aq --filter name=^pit-term-', { encoding: 'utf8', timeout: 8000 }).trim()
        assert('docker: no orphan pit-term-* containers after terminal close', left === '', left)
      } catch { /* docker CLI not usable from this shell */ }
    }
    if (isoProbe.created.sandbox?.backend !== 'sandbox-exec') {
      const isoPwd = (out.split('PIT_ENV_END').pop().match(/PIT_PWD=([^\s\u001b]*)/) || [])[1] || ''
      assert('isolated: shell starts in the primary root mount', isoPwd.startsWith(`/workspace/${primaryName}-`), isoPwd)
    }
    const outsideBlock = out.split('PIT_OUTSIDE_START').pop().split('PIT_OUTSIDE_END')[0]
    assert('isolated: cannot read file outside workspace', !outsideBlock.includes(OUTSIDE_MARKER), outsideBlock.trim().slice(0, 200))

    // ── (d) two workspace roots mounted under /workspace; renderer cwd is HOME ──
    const twoRootProbe = await page.evaluate(async ({ cwd }) => {
      const termId = 'smoke-two-roots'
      const chunks = []
      window.api.onTerminalData((id, data) => { if (id === termId) chunks.push(data) })
      const created = await window.api.terminalCreate(termId, cwd)
      const command = "printf '\\nPIT_MOUNTS_START\\n'; ls -1 /workspace; printf '\\nPIT_MOUNTS_END\\nPIT_PWD='; pwd; printf '\\nPIT_SECOND_START\\n'; cat /workspace/*/second-root.txt 2>&1; printf '\\nPIT_SECOND_END\\nPIT_TWO_DONE\\n'\r"
      await window.api.terminalWrite(termId, command)
      const start = Date.now()
      while (Date.now() - start < 25_000 && !chunks.join('').includes('PIT_TWO_DONE')) await new Promise((r) => setTimeout(r, 100))
      await new Promise((r) => setTimeout(r, 300))
      try { await window.api.terminalKill(termId) } catch {}
      return { created, output: chunks.join('') }
    }, { cwd: os.homedir() })
    if (twoRootProbe.created.sandbox?.backend === 'sandbox-exec') {
      console.log('SKIPPED  two-root mount probe: sandbox-exec has no /workspace mount.')
    } else {
      const twoRootOut = twoRootProbe.output
      const mountsBlock = twoRootOut.split('PIT_MOUNTS_START').pop().split('PIT_MOUNTS_END')[0]
      const mountNames = mountsBlock.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      assert('two roots: both roots are mounted under /workspace', mountNames.some((name) => name.startsWith(`${primaryName}-`)) && mountNames.some((name) => name.startsWith(`${secondName}-`)), mountsBlock.trim())
      assert('two roots: second root content is visible in the sandbox', twoRootOut.includes(SECOND_MARKER))
      const pwdTail = twoRootOut.split('PIT_MOUNTS_END').pop()
      const pwdMatch = pwdTail.match(/PIT_PWD=([^\s\u001b]*)/)
      assert('two roots: cwd is the primary root mount', (pwdMatch?.[1] || '').startsWith(`/workspace/${primaryName}-`), pwdMatch?.[0] || '')
    }
  }

  // ── (f) missing primary workspace folder: banner and fallback cwd ──
  const dockerUsable = autoInfo.detected.backend === 'docker' || autoInfo.available.includes('docker')
  const dockerImageReady = dockerUsable && autoInfo.image?.present === true
  const setTerminalSandbox = (terminalSandbox, targetPage = page) => targetPage.evaluate(async (value) => {
    const current = await window.api.loadSettings()
    const saved = await window.api.saveSettings({ ...current, terminalSandbox: value })
    if (saved && saved.error) throw new Error(saved.error)
  }, terminalSandbox)
  const movedPrimary = path.join(tempRoot, 'workspace-moved')
  const runMissingPrimaryProbe = async (termId) => {
    fs.renameSync(workspace, movedPrimary)
    try {
      return await page.evaluate(async ({ missing, termId }) => {
        const chunks = []
        window.api.onTerminalData((id, data) => { if (id === termId) chunks.push(data) })
        const created = await window.api.terminalCreate(termId, missing)
        await window.api.terminalWrite(termId, 'echo PIT_MISSING_PRIMARY_MARKER\r')
        const start = Date.now()
        while (Date.now() - start < 20_000 && !chunks.join('').includes('PIT_MISSING_PRIMARY_MARKER')) await new Promise((r) => setTimeout(r, 100))
        await new Promise((r) => setTimeout(r, 300))
        try { await window.api.terminalKill(termId) } catch {}
        return { created, output: chunks.join('') }
      }, { missing: workspace, termId })
    } finally {
      fs.renameSync(movedPrimary, workspace)
    }
  }

  await setTerminalSandbox('off')
  const missingProbe = await runMissingPrimaryProbe('smoke-missing-primary')
  const missingSandbox = missingProbe.created.sandbox
  assert('missing primary: banner names the missing folder and the fallback root', missingSandbox?.banner === `Workspace folder not found: ${workspace}. The terminal opened in ${workspaceB}.`, JSON.stringify(missingSandbox))
  assert('missing primary: falls back to legacy shell (off, not isolated)', missingSandbox?.requested === false && missingSandbox?.isolated === false && missingSandbox?.backend === 'none', JSON.stringify(missingSandbox))
  assert('missing primary: fallback shell works', missingProbe.output.includes('PIT_MISSING_PRIMARY_MARKER'))

  if (!dockerImageReady) {
    console.log(`SKIPPED  missing-primary Docker probe: Docker sandbox is not ready on this machine (docker=${dockerUsable}; imagePresent=${autoInfo.image?.present}).`)
  } else {
    await setTerminalSandbox('docker')
    const missingDockerProbe = await runMissingPrimaryProbe('smoke-missing-primary-docker')
    const missingDockerSandbox = missingDockerProbe.created.sandbox
    const rootKey = path.resolve(workspaceB).replace(/\\/g, '/').replace(/\/+$/, '')
    const normalizedKey = process.platform === 'win32' || process.platform === 'darwin' ? rootKey.toLowerCase() : rootKey
    const secondMount = `/workspace/${secondName}-${crypto.createHash('sha256').update(normalizedKey).digest('hex').slice(0, 8)}`
    assert('missing primary (Docker): banner names the missing folder and the second root mount', missingDockerSandbox?.banner === `Workspace folder not found: ${workspace}. The terminal opened in ${secondMount}.`, JSON.stringify(missingDockerSandbox))
    assert('missing primary (Docker): runs in the isolated Docker sandbox', missingDockerSandbox?.requested === true && missingDockerSandbox?.isolated === true && missingDockerSandbox?.backend === 'docker', JSON.stringify(missingDockerSandbox))
    assert('missing primary (Docker): sandboxed shell works', missingDockerProbe.output.includes('PIT_MISSING_PRIMARY_MARKER'))
  }

  // ── (e) missing Docker image path via test seam (no auto-pull) ──
  let noticePage = page
  if (!dockerUsable) {
    console.log(`SKIPPED  missing-image seam: Docker is not available on this machine (detected=${autoInfo.detected.backend}; available=[${autoInfo.available.join(', ')}]).`)
  } else {
    await page.evaluate(async () => {
      const current = await window.api.loadSettings()
      const saved = await window.api.saveSettings({ ...current, terminalSandbox: 'docker' })
      if (saved && saved.error) throw new Error(saved.error)
    })
    await stopApp(launched)
    const seamLaunch = await launchApp({ PIT_TERM_SANDBOX_TEST_SEAM: 'missing-docker-image' })
    launched = seamLaunch.app
    noticePage = seamLaunch.page
    const seamProbe = await seamLaunch.page.evaluate(async ({ workspace }) => {
      const termId = 'smoke-missing-image'
      const chunks = []
      window.api.onTerminalData((id, data) => { if (id === termId) chunks.push(data) })
      const created = await window.api.terminalCreate(termId, workspace)
      await window.api.terminalWrite(termId, 'echo PIT_MISSING_IMAGE_MARKER\r')
      const start = Date.now()
      while (Date.now() - start < 20_000 && !chunks.join('').includes('PIT_MISSING_IMAGE_MARKER')) await new Promise((r) => setTimeout(r, 100))
      await new Promise((r) => setTimeout(r, 300))
      try { await window.api.terminalKill(termId) } catch {}
      return { created, output: chunks.join('') }
    }, { workspace })
    const seamSandbox = seamProbe.created.sandbox
    assert('missing image: banner names the missing Docker image and pull command', seamSandbox?.banner === 'Not sandboxed: Docker image alpine:3.20 is not present (run: docker pull alpine:3.20)', JSON.stringify(seamSandbox))
    assert('missing image: falls back to legacy shell (docker, not isolated)', seamSandbox?.requested === true && seamSandbox?.isolated === false && seamSandbox?.backend === 'docker', JSON.stringify(seamSandbox))
    assert('missing image: legacy shell still works', seamProbe.output.includes('PIT_MISSING_IMAGE_MARKER'))
  }

  // ── (g) remove the primary workspace root while a terminal tab is open ──
  await setTerminalSandbox('off', noticePage)
  const openTools = noticePage.getByRole('button', { name: 'Open tools panel', exact: true })
  if (await openTools.isVisible().catch(() => false)) await openTools.click()
  const rightTerminalTab = noticePage.locator('[aria-label="Right tools"]').getByRole('tab', { name: 'Terminal', exact: true })
  await rightTerminalTab.waitFor({ state: 'visible', timeout: 10_000 })
  if ((await rightTerminalTab.getAttribute('aria-selected')) !== 'true') await rightTerminalTab.click()
  await noticePage.locator('.xterm').first().waitFor({ state: 'visible', timeout: 15_000 })
  await noticePage.waitForFunction(() => {
    const rows = document.querySelector('.xterm-rows')
    return !!rows && (rows.textContent || '').trim().length > 0
  }, undefined, { timeout: 15_000 }).catch(() => {})
  await sleep(800)
  const noticeRemove = await noticePage.evaluate(async (primaryPath) => {
    const snapshot = await window.api.workspaceGet()
    const roots = snapshot?.workspace?.roots || []
    const key = (value) => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const target = roots.find((root) => key(root.path) === key(primaryPath))
    if (!target) return { error: 'Primary root not found in workspace.' }
    const result = await window.api.workspaceRemoveRoot(target.id)
    if (result && result.error) return { error: result.error }
    return { roots: result?.workspace?.roots?.map((root) => root.path) || [] }
  }, workspace)
  assert('workspace notice: removing the open terminal root succeeds', Array.isArray(noticeRemove.roots) && noticeRemove.roots.length === 1, JSON.stringify(noticeRemove))
  const noticeBanner = noticePage.locator('.vd-terminal-workspace-banner')
  await noticeBanner.waitFor({ state: 'visible', timeout: 10_000 })
  const noticeText = (await noticeBanner.textContent()) || ''
  assert('workspace notice: banner names the removed root and the primary change',
    noticeText.includes(`Workspace folder removed: ${primaryName}.`) && noticeText.includes(`Primary workspace folder changed to ${secondName}.`) && noticeText.includes(`This terminal is still in ${primaryName}.`),
    noticeText)
  await sleep(1500)
  const noticeStillVisible = await noticeBanner.isVisible().catch(() => false)
  const noticeStillText = (await noticeBanner.textContent().catch(() => '')) || ''
  assert('workspace notice: banner stays visible after removal', noticeStillVisible && noticeStillText === noticeText, noticeStillText)
}

try {
  await main()
} catch (err) {
  failed = true
  console.error(`SMOKE ERROR: ${err?.message || err}`)
} finally {
  try { await stopApp(launched) } catch { /* ignore */ }
  try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* ignore */ }
}
const failedCount = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failedCount}/${results.length} checks passed${failed ? ' (smoke aborted on error)' : ''}`)
process.exitCode = failed || failedCount > 0 ? 1 : 0
