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
 *     is detected -> the shell is in /workspace, cannot read a file outside the
 *     workspace, and `env` hides filtered secrets. Otherwise prints SKIPPED with
 *     the reason and marks nothing as passed.
 */
import { execSync } from 'node:child_process'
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
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(workspace, { recursive: true })
fs.writeFileSync(path.join(workspace, 'README.md'), '# Terminal sandbox fixture workspace\n')
const OUTSIDE_MARKER = 'PIT_OUTSIDE_SECRET_MARKER_96'
fs.writeFileSync(path.join(tempRoot, 'outside-secret.txt'), `${OUTSIDE_MARKER}\n`)
const SECRET_VALUE = 'pit-smoke-secret-value-96'
const SAFE_VALUE = 'pit-smoke-safe-value-96'

fs.writeFileSync(path.join(userData, 'recent-workspaces.json'), JSON.stringify({ version: 1, paths: [workspace] }, null, 2))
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

async function main() {
  launched = await electron.launch({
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
  await page.waitForFunction(() => typeof window.api?.terminalCreate === 'function' && typeof window.api?.terminalSandboxInfo === 'function', undefined, { timeout: 15_000 })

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

  // ── (c) isolation probe only when a real isolated backend is detected ──
  if (autoInfo.detected.isolated !== true) {
    console.log(`SKIPPED  isolation probe: no isolated terminal sandbox backend on this machine (detected=${autoInfo.detected.backend}; available=[${autoInfo.available.join(', ')}]). Install Docker with alpine:3.20 or (Windows) WSL with bubblewrap to run it.`)
    return
  }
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
  assert('isolated: shell starts in /workspace', /PIT_PWD=\/workspace\b/.test(out), (out.match(/PIT_PWD=.*/) || [''])[0])
  const outsideBlock = out.split('PIT_OUTSIDE_START').pop().split('PIT_OUTSIDE_END')[0]
  assert('isolated: cannot read file outside workspace', !outsideBlock.includes(OUTSIDE_MARKER), outsideBlock.trim().slice(0, 200))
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
