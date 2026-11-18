/**
 * Local Linux/WSL verification for terminal sandbox (issue #63 / PR #68).
 * Run inside WSL OmniRushBox ~/pit-agent-build as non-root when possible:
 *   npx --yes tsx scripts/sandbox-verify-linux.mjs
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
    return { blocked: true, error: prepared.error }
  }
  const started = Date.now()
  const result = spawnSync(prepared.command, {
    cwd: prepared.cwd,
    env: prepared.env,
    shell: true,
    encoding: 'utf8',
    timeout: timeoutMs,
  })
  const payload = {
    step: label,
    status: result.status,
    signal: result.signal,
    timedOut: Boolean(result.error && result.error.code === 'ETIMEDOUT'),
    error: result.error ? String(result.error.message || result.error) : null,
    stdout: String(result.stdout || '').slice(0, 800),
    stderr: String(result.stderr || '').slice(0, 800),
    ms: Date.now() - started,
    backend: prepared.backend?.backend,
    isolated: prepared.isolated,
    guardLabel: prepared.guardLabel,
  }
  console.log(JSON.stringify(payload))
  return payload
}

const who = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim()
const bwrapPath = spawnSync('sh', ['-lc', 'command -v bwrap || true'], { encoding: 'utf8' }).stdout.trim()
const bwrapVer = spawnSync('bwrap', ['--version'], { encoding: 'utf8' })
console.log(JSON.stringify({
  step: 'probe',
  user: who,
  bwrapPath: bwrapPath || null,
  bwrapVersion: (bwrapVer.stdout || bwrapVer.stderr || '').trim() || null,
}))

const detection = detectTerminalSandbox('linux')
console.log(JSON.stringify({ step: 'detect_linux', detection }))

const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-sbx-linux-'))
const workspace = path.join(parent, 'work')
const sibling = path.join(parent, 'work-evil')
const tempDir = path.join(workspace, 'tmp')
fs.mkdirSync(workspace)
fs.mkdirSync(sibling)
fs.mkdirSync(tempDir)
const policy = { workspace, tempDir, network: false, mode: 'prefer' }
const bwrap = { backend: 'bubblewrap', available: true, isolated: true, guarantee: 'bwrap' }

if (!bwrapPath) {
  console.log(JSON.stringify({ step: 'STOP', error: 'bwrap not on PATH' }))
  process.exit(2)
}

// Smoke: can bwrap start at all for this user?
const usernsProbe = spawnSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-all', '--die-with-parent', 'true'], { encoding: 'utf8' })
if (usernsProbe.status !== 0) {
  console.log(JSON.stringify({
    step: 'STOP_USERNS',
    status: usernsProbe.status,
    stdout: usernsProbe.stdout,
    stderr: usernsProbe.stderr,
    error: usernsProbe.error ? String(usernsProbe.error.message || usernsProbe.error) : null,
  }))
  process.exit(3)
}

runPrepared('normal', prepareSandbox(policy, 'echo SANDBOX_OK', detection.backend === 'bubblewrap' ? detection : bwrap))

const write = prepareSandbox(policy, 'echo HOST_VISIBLE > /workspace/from-bwrap.txt; cat /workspace/from-bwrap.txt', detection.backend === 'bubblewrap' ? detection : bwrap)
runPrepared('workspace_write', write)
console.log(JSON.stringify({
  step: 'workspace_host_visible',
  exists: fs.existsSync(path.join(workspace, 'from-bwrap.txt')),
  content: fs.existsSync(path.join(workspace, 'from-bwrap.txt')) ? fs.readFileSync(path.join(workspace, 'from-bwrap.txt'), 'utf8').trim() : null,
}))

runPrepared(
  'home_write',
  prepareSandbox(policy, 'touch "$HOME/pit-sbx-probe" 2>&1; echo HOME_EXIT:$?; ls -la "$HOME/pit-sbx-probe" 2>&1 | head -1', detection.backend === 'bubblewrap' ? detection : bwrap),
)
runPrepared(
  'etc_write',
  prepareSandbox(policy, 'touch /etc/pit-sbx-probe 2>&1; echo ETC_EXIT:$?', detection.backend === 'bubblewrap' ? detection : bwrap),
)
// Sibling of workspace: policy guard should block absolute host path redirect
runPrepared(
  'sibling_redirect_blocked',
  prepareSandbox(policy, `echo leak > ${sibling}/leak.txt`, detection.backend === 'bubblewrap' ? detection : bwrap),
)

runPrepared(
  'network_off_curl_precheck',
  prepareSandbox(policy, 'curl -s https://example.com', detection.backend === 'bubblewrap' ? detection : bwrap),
)
// OS-level netns check (python3 avoids blockedNetworkCommand; ping may be absent in minimal binds)
const pyNet =
  'python3 -c "import socket; s=socket.create_connection((\'1.1.1.1\',53),2); print(\'NET_OK\')"'
runPrepared(
  'network_off_python',
  prepareSandbox(policy, pyNet, detection.backend === 'bubblewrap' ? detection : bwrap),
  12000,
)
runPrepared(
  'network_on_python',
  prepareSandbox({ ...policy, network: true }, pyNet, detection.backend === 'bubblewrap' ? detection : bwrap),
  12000,
)
runPrepared(
  'network_on_curl',
  prepareSandbox(
    { ...policy, network: true },
    'curl -sS --connect-timeout 3 -o /dev/null -w %{http_code} https://example.com; echo',
    detection.backend === 'bubblewrap' ? detection : bwrap,
  ),
  15000,
)

runPrepared(
  'timeout_kill',
  prepareSandbox(policy, 'sleep 30; echo DONE', detection.backend === 'bubblewrap' ? detection : bwrap),
  2500,
)

runPrepared(
  'require_mode',
  prepareSandbox({ ...policy, mode: 'require' }, 'echo REQUIRE_OK', detection.backend === 'bubblewrap' ? detection : bwrap),
)

console.log(JSON.stringify({
  step: 'artifacts',
  workspaceFiles: fs.readdirSync(workspace),
  siblingFiles: fs.readdirSync(sibling),
  homeProbeExists: fs.existsSync(path.join(os.homedir(), 'pit-sbx-probe')),
}))
