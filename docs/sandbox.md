<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# Terminal sandbox

Opt-in OS isolation for approved `run_command` tasks. Settings → Tools & Approvals → **Terminal sandbox** (`off` / `prefer` / `require`). Default remains **off**.

Implementation: `electron/terminalSandbox.ts`, wired through `electron/agentCommandRunner.ts`.

## Backend selection

| Platform | Preference order | Isolated? |
|----------|------------------|-----------|
| Windows | Docker (`alpine:3.20`) → WSL2 + `bwrap` → Job Object label | Docker/WSL yes; Job Object **no** |
| Linux | `bwrap` → Docker | yes when available |
| macOS | `sandbox-exec` → Docker | yes when available |

`require` refuses any backend with `isolated: false` (including Windows Job Object and `none`).

## Per-OS verification (issue #63)

| OS / backend | Verified | How verified | Known limits |
|--------------|----------|--------------|--------------|
| Windows Docker | **y** | `npx tsx scripts/sandbox-verify-win.mjs` on this host: normal echo works; host absolute redirect blocked by policy; `/workspace` writes visible on host; `/root` and `/etc` writes Permission denied; `ping` with `network:false` → Network unreachable; curl/wget refused by pre-check when network off; Require succeeds with Docker | Needs Docker daemon + local `alpine:3.20`. Memory stress (`dd` ~1.5 GiB into 1 g container) hits the limit and stalls until the runner timeout kills the process tree; not a precise OOM assertion. |
| Windows Job Object | **y** (as designed) | Forced `windows-job-object` detection: Prefer runs the raw command; Require refused; outside `C:\…` redirect blocked; long `Start-Sleep` killed by spawn timeout | **Label only** — no `CreateJobObject` memory/CPU APIs, no FS/network isolation. Child kill is the existing process-tree + timeout path in `agentCommandRunner`. |
| Windows WSL-bwrap | **n** (not selected here) | Host prefers Docker when available | Verified indirectly via Linux bubblewrap args unit tests; live WSL-bwrap needs a distro with `bwrap` and Docker unavailable/disabled. |
| Linux bubblewrap | **n** on OmniRushBox | `command -v bwrap` / `apt list --installed bubblewrap` → **not installed** (package was **not** installed for this QA) | Install `bubblewrap` to enable. Profile: `--unshare-all`, bind `/workspace` + `/tmp`, `--unshare-net` unless `network:true`, `--die-with-parent`. `$HOME` is not bound (hidden). |
| Linux missing-bwrap fallback | **y** | With PATH cleared of `bwrap`, `detectTerminalSandbox('linux')` returns `none` (or Docker if still on PATH). Prefer runs unsandboxed; Require errors: *Terminal sandbox is required, but no OS isolation backend is available.* | Never uninstall packages to test; use PATH only. |
| macOS `sandbox-exec` | **NOT CHECKED** | Needs a Mac (tracked in #65) | Deny-by-default profile; allow writes under workspace/temp; network allow/deny from policy. Covered by unit string checks only. |

## Policy layers

1. **Network tool pre-check** — when `network:false`, commands matching curl/wget/Invoke-WebRequest/ssh/etc. fail before spawn.
2. **Redirect path guard** — best-effort block of `>` / `>>` / `Set-Content` / `Out-File` targets outside workspace/temp. Isolated backends also allow `/workspace…` and `/tmp…` (container mounts).
3. **OS backend** — Docker/bwrap/sandbox-exec enforce mounts and namespaces when selected.

## Tests

- Unit: `electron/__tests__/terminalSandbox.test.ts` (detection labels, env filter, network/path guards, command builders, Require refusal, `/workspace` mount allowance).
- Live scripts (local only, not CI): `scripts/sandbox-verify-win.mjs`, `scripts/sandbox-verify-linux.mjs`.
