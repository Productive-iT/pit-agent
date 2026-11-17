/**
 * Local Linux/WSL verification for terminal sandbox (issue #63).
 * Run inside WSL OmniRushBox ~/pit-agent-build: npx --yes tsx scripts/sandbox-verify-linux.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  detectTerminalSandbox,
  prepareSandbox,
} from '../electron/terminalSandbox.ts'

function runPrepared(label, prepared, timeoutMs = 25000) {
  if ('error' in prepared) {
    console.log(JSON.stringify({ step: label, blocked: true, error: prepared.error }))
    return
  }
  const started = Date.now()
  const result = spawnSync(prepared.command, {
    cwd: prepared.cwd,
    env: prepared.env,
    shell: true,
    encoding: 'utf8',
    timeout: timeoutMs,
  })
  console.log(JSON.stringify({
    step: label,
    status: result.status,
    signal: result.signal,
    timedOut: Boolean(result.error && result.error.code === 'ETIMEDOUT'),
    error: result.error ? String(result.error.message || result.error) : null,
    stdout: String(result.stdout || '').slice(0, 600),
    stderr: String(result.stderr || '').slice(0, 600),
    ms: Date.now() - started,
    backend: prepared.backend?.backend,
    isolated: prepared.isolated,
    guardLabel: prepared.guardLabel,
  }))
}

const bwrapPath = spawnSync('sh', ['-lc', 'command -v bwrap || true'], { encoding: 'utf8' }).stdout.trim()
const aptBubble = spawnSync('sh', ['-lc', 'apt list --installed 2>/dev/null | grep -i bubblewrap || true'], { encoding: 'utf8' }).stdout.trim()
console.log(JSON.stringify({ step: 'bwrap_probe', bwrapPath: bwrapPath || null, aptBubble: aptBubble || null, note: 'Did not install bubblewrap.' }))

const detection = detectTerminalSandbox('linux')
console.log(JSON.stringify({ step: 'detect_linux', detection }))

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-sbx-linux-'))
const tempDir = path.join(workspace, 'tmp')
fs.mkdirSync(tempDir)
const policy = { workspace, tempDir, network: false, mode: 'prefer' }

if (detection.backend === 'bubblewrap') {
  runPrepared('bwrap_normal', prepareSandbox(policy, 'echo SANDBOX_OK', detection))
  runPrepared(
    'bwrap_outside_home',
    prepareSandbox(policy, 'touch "$HOME/pit-sbx-probe" 2>&1; echo HOME_EXIT:$?; echo ok > /workspace/inside.txt; cat /workspace/inside.txt', detection),
  )
  runPrepared(
    'bwrap_outside_etc',
    prepareSandbox(policy, 'touch /etc/pit-sbx-probe 2>&1; echo ETC_EXIT:$?', detection),
  )
  runPrepared(
    'bwrap_network_off',
    prepareSandbox(policy, 'ping -c 1 -W 2 1.1.1.1; echo NET_EXIT:$?', detection),
  )
  runPrepared(
    'bwrap_network_on',
    prepareSandbox({ ...policy, network: true }, 'ping -c 1 -W 2 1.1.1.1; echo NET_EXIT:$?', detection),
  )
} else {
  console.log(JSON.stringify({ step: 'bwrap_skipped', reason: 'bwrap not installed; testing fallback paths only' }))
}

// Missing-bwrap fallback: PATH with no binaries named bwrap (never uninstall the package).
const prevPath = process.env.PATH
const hideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-no-bwrap-'))
process.env.PATH = hideDir
const fallback = detectTerminalSandbox('linux')
const pathHasBwrap = Boolean(spawnSync('sh', ['-lc', 'command -v bwrap'], { encoding: 'utf8', env: { ...process.env, PATH: hideDir } }).stdout?.trim())
console.log(JSON.stringify({ step: 'missing_bwrap_detect', fallback, pathHasBwrap }))
const requireFallback = prepareSandbox({ ...policy, mode: 'require' }, 'echo NO', fallback)
console.log(JSON.stringify({ step: 'missing_bwrap_require', requireFallback }))
const preferFallback = prepareSandbox({ ...policy, mode: 'prefer' }, 'echo FALLBACK_OK', fallback)
runPrepared('missing_bwrap_prefer_run', preferFallback)
process.env.PATH = prevPath
// Explicit none-backend Require refusal (matches code path when no OS isolation exists)
const none = { backend: 'none', available: false, isolated: false, guarantee: 'none' }
console.log(JSON.stringify({
  step: 'explicit_none_require',
  result: prepareSandbox({ ...policy, mode: 'require' }, 'echo NO', none),
}))

console.log(JSON.stringify({ step: 'artifacts', files: fs.readdirSync(workspace) }))
