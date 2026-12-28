<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# Terminal sandbox

Opt-in OS isolation for approved `run_command` tasks. Settings → Tools & Approvals → **Terminal sandbox** (`off` / `prefer` / `require`). Default remains **off**.

Implementation: `electron/terminalSandbox.ts`, wired through `electron/agentCommandRunner.ts`.

Agent `run_command` tasks mount the active workspace roots. When only one active root is configured (home and drive roots are ignored), it keeps the existing `/workspace` mount; with two or more active roots, each existing root is mounted at `/workspace/<rootName>-<pathHash>` (safe root name plus a short hash of the full root path, so the same folder keeps the same mount when the root order changes). Missing roots are skipped but still count as active roots, so a two-root workspace with one missing root mounts the remaining root at `/workspace/<rootName>-<pathHash>`, not `/workspace`. The primary existing root is the working directory. The host path guard allows writes inside any mounted root.

## Integrated terminal (live PTY) sandbox (#96)

Separate setting: Settings → Tools & Approvals → **Integrated terminal sandbox** (`terminalSandbox`: `off` default, `auto`, `docker`, `bwrap`, `wsl-bwrap`, `sandbox-exec`), handled by `electron/handlers/terminal.ts`. It uses the same root-only mount and network policy through `buildTerminalShellPlan`: only the active workspace roots from main-process state are bind-mounted, each at `/workspace/<rootName>-<pathHash>` (even with one root, so the terminal never uses `/workspace`), the primary root mount is the working directory, the sandbox temp folder is at `/tmp`, network is off, `terminalFilterEnv` is always applied to sandboxed shells, and there is no home mount, no `--privileged`, and no Docker socket. Renderer cwd, `HOME` / `%USERPROFILE%`, and drive or filesystem roots are never mounted (a defensive check rejects them). With no workspace root the normal shell runs with `Not sandboxed: no workspace folder is open`. When the primary workspace root folder is missing, the terminal opens in another existing root (or the home folder) and shows a `Workspace folder not found: <path>. The terminal opened in <path>.` banner; a sandboxed shell uses another mounted root as its cwd. Running terminals show a yellow notice when their workspace root is removed or the primary root changes, and new terminals open in the new primary root. `off` returns the exact legacy spawn (`powershell.exe` / `bash`, no args, same env object). Docker uses `docker run -it --rm --pull never --name pit-term-<pid>-<runId>-<id> --init --network none --user 1000:1000 --memory 1g --cpus 1 -v <root>:/workspace/<rootName>-<pathHash> ... -v <temp>:/tmp -w /workspace/<primaryRootName>-<pathHash> alpine:3.20 sh`. Before a Docker spawn the cached `docker image inspect alpine:3.20` probe (bounded timeout) runs; a missing image never pulls — it falls back to the normal shell with `Not sandboxed: Docker image alpine:3.20 is not present (run: docker pull alpine:3.20)`. An explicit backend (`docker`, `bwrap`, `wsl-bwrap`, `sandbox-exec`) checks its own availability and is never silently replaced by another backend. Windows Job Object and `none` never claim isolation; an unavailable backend or failed detection falls back to the normal shell with a visible `Not sandboxed: <reason>` banner. bubblewrap interactive mounts use `--ro-bind-try` for `/bin` and `/lib64`. Containers are force-removed on `terminal:kill`, PTY exit, and `before-quit`, scoped to the current app run so another running instance keeps its live containers; when the terminal handlers register, stale `pit-term-*` containers whose owning app process is gone are removed and live ones are kept. `terminalSandbox:info` returns the setting, cached detection result (60 s TTL, spawnSync timeouts), and available backends for the settings page. Local check: `node scripts/smoke-terminal-sandbox.mjs` (part (c) prints SKIPPED when no isolated backend exists on the machine).

`terminalSandbox:info` also reports whether the local Docker image is present (`image: { name, present }`). Settings → Tools & Approvals → **Sandbox image** shows this state and refreshes it after **Prepare sandbox image**.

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
| Windows Docker | **y** | `npx tsx scripts/sandbox-verify-win.mjs` on this host: normal echo works; host absolute redirect blocked by policy; `/workspace` writes visible on host; `/root` and `/etc` writes Permission denied; `ping` with `network:false` → Network unreachable; curl/wget refused by pre-check when network off; Require succeeds with Docker. `electron/__tests__/terminalSandboxReal.test.ts` (`npm run test:sandbox-real`) also passes a real PTY with two roots on this host: primary-root cwd, host-visible write, outside read and write denied, loopback connection refused, secret env filtered | Needs Docker daemon + local `alpine:3.20`. Memory stress (`dd` ~1.5 GiB into 1 g container) hits the limit and stalls until the runner timeout kills the process tree; not a precise OOM assertion. |
| Windows Job Object | **y** (as designed) | Forced `windows-job-object` detection: Prefer runs the raw command; Require refused; outside `C:\…` redirect blocked; long `Start-Sleep` killed by spawn timeout | **Label only** — no `CreateJobObject` memory/CPU APIs, no FS/network isolation. Child kill is the existing process-tree + timeout path in `agentCommandRunner`. |
| Windows WSL-bwrap | **y** (profile via OmniRushBox) | Host Windows still prefers Docker when available, so this backend is not selected on the Windows app path. Same `bwrap` profile verified live in WSL distro **OmniRushBox** as user `pitqa` (`bubblewrap 0.8.0`, unprivileged userns OK). `terminalSandboxReal.test.ts` passed the real two-root PTY check through `wsl.exe` + `bwrap` in OmniRushBox on this host. Detection decodes the UTF-16LE `wsl.exe -l -q` list and allows 5 s for a cold start. | Selecting WSL-bwrap on Windows requires Docker unavailable/disabled. |
| Linux bubblewrap | **y** on OmniRushBox | `scripts/sandbox-verify-linux.mjs` as `pitqa` in `~/pit-agent-build`: normal echo OK; `/workspace` write host-visible; `$HOME` and `/etc` writes fail (mounts hidden); sibling of workspace not writable inside bwrap; `network:false` blocks curl pre-check and python socket → Network unreachable; `network:true` python `NET_OK`; spawn timeout kills `sleep` tree; Require succeeds with bwrap | `ping` absent in minimal binds — use python3/curl. Curl HTTPS may hit missing CA bundle (`curl: (77)`) without `/etc/ssl` bind; TCP still works. Sibling under host `/tmp` can slip the redirect allowlist (`/tmp…` mounts) but OS still blocks the write. |
| Linux missing-bwrap fallback | **y** | With PATH cleared of `bwrap`, `detectTerminalSandbox('linux')` returns `none` (or Docker if still on PATH). Prefer runs unsandboxed; Require errors: *Terminal sandbox is required, but no OS isolation backend is available.* | Never uninstall packages to test; use PATH only. |
| macOS `sandbox-exec` | **CI job defined, not yet run on a Mac** | `terminalSandboxReal.test.ts` runs a real PTY under `sandbox-exec` in the `sandbox-real` CI job (`macos-latest`): workspace read/write, two roots, cwd, outside read/write denied, loopback refused, secret env filtered. | Deny-by-default profile with resolved paths (`/var`, `/tmp` → `/private/...`); reads are limited to `/usr`, `/bin`, `/lib`, `/System`, `/private/etc`, `/dev`, workspace roots and temp; writes are limited to workspace roots, temp, `/dev/null` and `/dev/tty`; process exec/fork, signal and sysctl reads are allowed; file metadata is readable for path resolution; network allow/deny from policy. Not checked on a local Mac yet (#65). |

## Policy layers

1. **Network tool pre-check** — when `network:false`, commands matching curl/wget/Invoke-WebRequest/ssh/etc. fail before spawn.
2. **Redirect path guard** — best-effort block of `>` / `>>` / `Set-Content` / `Out-File` targets outside the mounted roots/temp (`run_command` with several roots allows every root). Isolated backends also allow `/workspace…` and `/tmp…` (container mounts).
3. **OS backend** — Docker/bwrap/sandbox-exec enforce mounts and namespaces when selected.

## Tests

- Unit: `electron/__tests__/terminalSandbox.test.ts` (detection labels, env filter, network/path guards, command builders, Require refusal, `/workspace` mount allowance).
- Real backends: `electron/__tests__/terminalSandboxReal.test.ts` (`npm run test:sandbox-real`). Runs the real terminal plan through a real PTY for each isolated backend on the machine (Docker, WSL + bwrap, Linux bwrap, macOS sandbox-exec): two workspace roots, primary-root cwd, host-visible write, a host file outside the roots cannot be read or written, a loopback connection is refused, and secret env vars are filtered. Skips when no isolated backend is available (for example a plain Windows runner) unless `PIT_SANDBOX_REAL_REQUIRE=1` is set, which fails the run instead. CI job `sandbox-real` runs it on `ubuntu-24.04` (installs `bubblewrap` and allows unprivileged user namespaces) and `macos-latest`. CI job `sandbox-real-windows` runs it on `windows-latest` with WSL2 Ubuntu and `bubblewrap` (the hosted Windows runner's Docker daemon only runs Windows containers, so the job uses the WSL+bubblewrap backend). Both CI jobs set `PIT_SANDBOX_REAL_REQUIRE=1`, so the Linux/macOS and Windows jobs fail when no isolated backend is detected instead of passing with a skipped suite.
- Live scripts (local only, not CI): `scripts/sandbox-verify-win.mjs`, `scripts/sandbox-verify-linux.mjs`.
