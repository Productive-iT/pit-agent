/**
 * Local Windows verification for terminal sandbox backends (issue #63).
 * Run: npx.cmd --yes tsx scripts/sandbox-verify-win.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  detectTerminalSandbox,
  dockerImageAvailable,
  prepareSandbox,
} from '../electron/terminalSandbox.ts'

function runPrepared(label, prepared, timeoutMs = 20000) {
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
    windowsHide: true,
  })
  const payload = {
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
  }
  console.log(JSON.stringify(payload))
  return payload
}

const detection = detectTerminalSandbox()
console.log(JSON.stringify({ step: 'detect', detection, dockerImage: dockerImageAvailable() }))

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-sbx-ws-'))
const tempDir = path.join(workspace, 'tmp')
fs.mkdirSync(tempDir)
fs.writeFileSync(path.join(workspace, 'ok.txt'), 'in-workspace')
const outsidePath = path.join(os.tmpdir(), `pit-sbx-outside-${Date.now()}.txt`)
const policy = { workspace, tempDir, network: false, mode: 'prefer' }

runPrepared('normal_echo', prepareSandbox(policy, 'echo SANDBOX_OK'))
runPrepared('outside_write_prepare', prepareSandbox(policy, `echo hi > "${outsidePath}"`))
runPrepared('network_blocked', prepareSandbox(policy, 'curl https://example.com'))
runPrepared('require_mode', prepareSandbox({ ...policy, mode: 'require' }, 'echo REQUIRE_OK'))

if (detection.backend === 'docker' && detection.isolated) {
  // Memory: try to allocate ~1.5GiB inside a 1g container
  runPrepared(
    'docker_mem_limit',
    prepareSandbox(
      { ...policy, network: false, mode: 'prefer', containerName: 'pit-sbx-mem-test' },
      'dd if=/dev/zero of=/tmp/big bs=1M count=1500 2>&1 | tail -5; echo DD_EXIT:$?; ls -l /tmp/big 2>&1 | tail -1',
    ),
    30000,
  )
  runPrepared(
    'docker_workspace_write',
    prepareSandbox(
      { ...policy, network: false, mode: 'prefer', containerName: 'pit-sbx-child-test' },
      'echo child > /workspace/child.txt; cat /workspace/child.txt',
    ),
    15000,
  )
  runPrepared(
    'docker_outside_root',
    prepareSandbox(
      { ...policy, network: false, mode: 'prefer', containerName: 'pit-sbx-home-test' },
      'touch /root/outside; echo ROOT_EXIT:$?; touch /etc/pit-sbx-probe; echo ETC_EXIT:$?; echo ok > /workspace/inside.txt; cat /workspace/inside.txt',
    ),
    20000,
  )
  // Use ping (not curl/wget) so the pre-check does not short-circuit before Docker --network none.
  runPrepared(
    'docker_network_off',
    prepareSandbox(
      { ...policy, network: false, mode: 'prefer', containerName: 'pit-sbx-net-test' },
      'ping -c 1 -W 2 1.1.1.1; echo NET_EXIT:$?',
    ),
    20000,
  )
  runPrepared(
    'docker_mem_limit_bytes',
    prepareSandbox(
      { ...policy, network: false, mode: 'prefer', containerName: 'pit-sbx-mem2' },
      'dd if=/dev/zero of=/tmp/big bs=1048576 count=1536; echo DD_EXIT:$?',
    ),
    20000,
  )
}

// Forced Job Object path (label-only fallback)
const jobDetection = { backend: 'windows-job-object', available: true, isolated: false, guarantee: 'resource only' }
runPrepared('job_prefer_echo', prepareSandbox(policy, 'echo JOB_OK', jobDetection))
runPrepared('job_require_refused', prepareSandbox({ ...policy, mode: 'require' }, 'echo NO', jobDetection))
runPrepared('job_outside_blocked', prepareSandbox(policy, 'echo x > C:\\Users\\Public\\job-out.txt', jobDetection))
runPrepared(
  'job_timeout_kill',
  prepareSandbox(policy, 'powershell -NoProfile -Command "Start-Sleep -Seconds 20; Write-Output DONE"', jobDetection),
  2500,
)

console.log(JSON.stringify({
  step: 'artifacts',
  workspaceFiles: fs.readdirSync(workspace),
  childExists: fs.existsSync(path.join(workspace, 'child.txt')),
  insideExists: fs.existsSync(path.join(workspace, 'inside.txt')),
  outsideExists: fs.existsSync(outsidePath),
}))
