# PIT Agent capabilities

Status uses **implemented**, **scaffolded**, or **planned**. “Tested” means the
named automated or manual check actually ran; it does not imply every OS or
provider was exercised. This table reflects released 1.4.0 plus the merged
1.5.0 work (#75–#79); see `docs/ROADMAP.md`.

## Release status

- **1.4.0** — released 2026-11-21 (tag `v1.4.0`). Open items: #64 (Windows code
  signing), #65 (macOS packaging, signing, notarization, and Intel/Apple
  Silicon QA), #66 (Microsoft 365 sign-in needs an Azure app registration).
  Unsigned builds show OS first-launch warnings, and live Microsoft 365 sign-in
  is not available until #66 closes.
- **1.5.0** — in progress: merged #75–#79 (PRs #94, #95, #98, #99, #100); open
  #80–#93, #96, #97.

| Capability | Status | Tested where | How to use | Gap |
|---|---|---|---|---|
| AI chat and provider fallback | implemented | Vitest suite, smoke, agent evals, local SSE stream-termination integration test | Configure a provider in Settings and open Agent; Auto retries transient provider/model failures | Live provider behavior varies by quota/model; real external outage testing is intentionally not performed |
| Local Ollama | implemented | provider/unit/smoke mock paths | Install Ollama separately, load a model, configure the local provider | Runtime/model health is not continuously monitored |
| VS Code Bridge | implemented | bridge tests, packaged VSIX byte validator, Playwright/portable VS Code bridge run with local Ollama | Install VS Code separately, then install the bundled VSIX; configure Ollama for inline completion | Cursor still leads in model quality, native polish, and large-scale indexing |
| Browser open/read/screenshot | implemented | browser unit tests and 56/56 packaged Electron smoke | Enable Settings → Tool permissions → browser tool, then approve browser actions | External live-page approval review still needs manual packaged QA |
| Browser click/fill/wait | implemented | validation tests and TypeScript build | Use browser operations with bounded CSS selectors | No automated sign-in or arbitrary script execution by design |
| Restricted commands | implemented | policy tests and smoke | Enable restricted command mode in Settings | Policy filter is not an OS sandbox |
| API testing | implemented | API helper tests and smoke/evals | Approve `api_request` for bounded HTTP checks | No browser JS; database access is a separate opt-in |
| ZIP/archive workflows | implemented | archive/reliability tests and smoke | Ask the agent to inventory/extract an archive | Other archive formats are not included |
| CSV/structured data | implemented | `electron/__tests__/dataTools.test.ts` | Enable Settings → Tool permissions → CSV / Excel tools; use `spreadsheet_read` or `spreadsheet_write` | CSV is robustly supported; workbook formulas are not evaluated |
| Excel workbooks | partial | optional-driver round-trip plus unavailable-driver test | Enable CSV / Excel tools and install the optional `xlsx` package | The app keeps `xlsx` optional; packaged builds without it report a clear unavailable error |
| SQLite/Postgres | partial | SQLite read-only runtime, unavailable-`pg` test, disposable psql client at 127.0.0.1:55999 | Enable the individual database setting, then approve the dangerous read | SQLite uses a read-only runtime; the app still needs optional `pg`; the disposable Postgres server was stopped after the client check |
| PDF extraction | implemented | text and Flate-stream unit tests | Enable PDF text extraction and use `pdf_extract_text` | Basic unencrypted text extraction; scanned/encrypted/complex layout PDFs may return no text |
| Image/OCR | implemented | unit tests plus packaged OCR smoke | Enable Offline OCR; English works offline by default, while other languages use local workspace `.traineddata` | Bundled English is checksum-pinned; other languages are not downloaded automatically |
| Session recovery/checkpoints | implemented | reliability tests and smoke | Open Sessions and restore a checkpoint | User must review restore actions |
| Local diagnostics | implemented | redaction/rotation tests, packaged Help-panel flow | Open Help → Diagnostics to inspect the last 200 redacted local log lines and copy the bounded report | Logs are local-only; clipboard access depends on the desktop environment |
| Deep project index | implemented | index tests, 5,000-file benchmark, packaged smoke | Enable indexing, then use `search_code`, `go_to_definition`, or `find_usages`; the sidebar shows index status | Current symbol extraction is TypeScript-service/regex based rather than a universal parser; large-repo limits are bounded |
| Safe agent changes and undo | implemented | approval-page/policy/checkpoint tests, packaged UI prompt path | Choose Always ask, Ask risky only, or Auto in Settings; review exact previews, then approve/edit/reject; use Sessions → Undo last agent change | Undo refuses ambiguous later edits rather than overwriting user work; commands still require policy approval |
| Workspace file mutation gate | implemented | workspace guard and policy tests, packaged smoke | Use editor and explorer file actions; renderer writes, creates, renames, and deletes outside the active workspace root are rejected (path normalization, symlink and `..` escape checks), and workspace switches confirm | Agent shell commands still follow their own approval policy |
| Terminal secret env filter | implemented | `electron/__tests__/terminalEnv.test.ts`, sandbox env-filter tests | Enable Settings → Tools & Approvals → Hide secrets from integrated terminal (off by default) | Filters env vars matching token/secret/password/key/credential at PTY spawn; a sandboxed integrated terminal (#96) always filters them |
| Integrated terminal sandbox (#96) | implemented | `electron/__tests__/terminalSandboxInteractive.test.ts`, `electron/__tests__/terminalSandbox.test.ts`, real backend `electron/__tests__/terminalSandboxReal.test.ts` (local Docker and WSL + bwrap; CI jobs `sandbox-real` on Linux `bwrap` and macOS `sandbox-exec`, and `sandbox-real-windows` on Windows WSL+bubblewrap), local `scripts/smoke-terminal-sandbox.mjs` | Settings → Tools & Approvals → Integrated terminal sandbox: `off` (default) / `auto` / `docker` / `bwrap` / `wsl-bwrap` / `sandbox-exec` | Live interactive shell in Docker (`-it --rm`, `pit-term-<pid>-<runId>-<id>`), Linux `bwrap`, WSL+`bwrap`, or macOS `sandbox-exec`; only workspace roots are mounted: agent commands use `/workspace` for one root and `/workspace/<rootName>-<pathHash>` for several roots, and the terminal mounts each root at `/workspace/<rootName>-<pathHash>` (`<pathHash>` is a short hash of the full root path, so a root keeps the same mount when the root order changes), network off, filtered env, no home mount/`--privileged`/docker socket. Unavailable backend or Windows Job Object/`none` falls back to the normal shell with a visible `Not sandboxed: <reason>` banner and never claims isolation. Running terminals show a yellow notice when their workspace root is removed or the primary root changes. Containers killed/removed on close and app quit; cleanup is scoped to this app run (another running instance's live containers are kept); stale containers whose owning app process is gone are removed on start. Settings page lists detected backends. The real backend test runs a real PTY per available isolated backend and skips when none is available |
| Lazy explorer tree | implemented | `ExplorerTree.test.tsx`, smoke | Open a folder in Code → Explorer and expand folders on demand | Symlinked folders are listed but not expandable; each folder page loads 200 entries plus Show more |
| Per-tab dirty buffers and Save all | implemented | editor tab tests, window-close helper tests, smoke | Edit open tabs, use File → Save all, and answer the close prompt | Explorer rename recreates the tab model and drops that tab’s undo history; a hung renderer falls back to the last published dirty snapshot |
| Workspace search and replace | implemented | `workspaceSearch.test.ts`, `workspaceReplaceApply.test.ts`, `WorkspaceSearchPanel.test.tsx` | Open Code → Search, review the grouped preview, then replace selected, in one file, or all | Search respects `.gitignore`, lists skipped binary/large files, skips files changed since the search, and edits open tabs as unsaved buffers |
| Ctrl+K selection edit with diff preview | implemented | `selectionEdit` unit/main/component tests, local real-app smoke (`scripts/smoke-selection-edit.mjs`) | Turn on Settings → Context & Rules → Edit selection with AI, select code or place the cursor on a line, press Ctrl+K, describe the edit, review hunks, then accept or reject per hunk or as a whole | Off by default; hosted providers also need Allow non-local selection edit providers; `.env*`, keys, certificates, SSH/cloud credential folders, and secret files are excluded |
| Local semantic codebase index | implemented | `semanticIndex` unit tests, local real-app smoke (`scripts/smoke-semantic-index.mjs`) | Turn on Settings → Context & Rules → Semantic codebase index, install a local embedding GGUF in Local models, then let it build or click Rebuild index; `repo_search` uses semantic chunks when ready | Off by default; requires a local embedding model and falls back to keyword search when it is missing; chunk embeddings are capped by the size setting; files over 512 KB, lockfiles, `node_modules`/`dist`/`build`, and `.env*`/key/certificate/secret files are never indexed |
| Chat @-mentions for files, folders, symbols and git diff | implemented | `contextMentions` lib/main/component tests, local real-app smoke (`scripts/smoke-mentions.mjs`) | Type `@` in chat, pick files, folders, documents, rules, symbols, or working tree/staged/file git diffs, remove chips, and send; `@codebase` appears only when the local semantic index is enabled and ready and attaches the top 8 semantic chunks | Mentions resolve in main through the workspace guard; outside-root and excluded files (`.env*`, keys, certs, secret paths) are rejected; folders attach a tree listing and top files only; over the mention budget (default 12,000 tokens) trims the largest file with a visible trimmed note, then blocks send; no network for local mentions |
| Side-by-side model compare | implemented | `modelCompare` lib/main/UI tests, `conversationStore` compared-record test, local real-app smoke (`scripts/smoke-model-compare.mjs`) | Turn on Settings → Models → Model compare, type a prompt, click Compare, pick 2-3 models, confirm once if any model is remote (estimated cost or unknown), then Stop all or pick Use this | Off by default; hard cap 3 models; remote models always ask for confirmation (no remember choice); each stream times out at 120 s; compare mode has no tools; local-only smoke uses fake loopback servers |
| Chat folders and pinned conversations | implemented | `conversationFolders` store tests, `sessionsFolders` component tests, local real-app smoke (`scripts/smoke-chat-folders.mjs`) | Open Sessions; use New folder, the ⋯ menu or right-click for Pin/Unpin, Move to folder, Rename and Delete, or drag a chat onto a folder; search covers folders and pins | Local userData only; delete-folder with chats asks a second confirmation; a corrupt or unknown store version loads read-only with an error banner and is never overwritten |
| Resumable sessions | implemented | conversation/reliability/session tests, packaged restart harness | Sessions are saved locally; press Resume after restart to restore chat and workspace context | A forced kill can lose the most recent unsaved debounce window; resume never runs commands automatically |

## Environment evidence

- Windows 1.1.0 installer and portable artifacts were rebuilt. Packaged smoke
  passed 56/56, and the packaged capability validator confirmed the bridge
  VSIX, bundled OCR, ASAR, editor, updater, and node-pty. Fresh native Windows
  UI QA now passes NSIS license/custom-folder/install/Finish and portable
  launch; screenshots and event evidence are under
  `.work/vm-results/windows-installer-final/`.
- The verified Ubuntu Server 24.04.5 ISO is in `C:/vd-vms/iso` with SHA-256
  recorded in `.work/vm-results/ubuntu.md`. The NAT VM was recreated under
  `C:/vd-vms/machines` with the requested BIOS/VMSVGA/128 MiB/4 CPU/8 GiB/
  60 GiB configuration. Guestcontrol was probed 30 times at 60-second
  intervals but never became ready; the exact VBoxManage error is recorded in
  `.work/vm-results/ubuntu.md`, so no in-guest app-flow result is claimed.
- Windows VM was skipped because `C:/vd-vms/iso` contained no Windows ISO and
  the official Enterprise download requires registration; the exact URL and
  page requirement are recorded in `.work/vm-results/win.md`.
- A read-only D: space scan excluded `D:/PIT` and `D:/pers/Desktop Agent` and
  produced `C:/vd-vms/D-CLEANUP-CANDIDATES.md`. Nothing was deleted; the report
  estimates 6.09 GB in rebuildable candidates and marks all other paths
  `ask me`.
- macOS remains CI-only/pending a Mac run; use the generated checklist under
  `.work/mac-test/`.
- Ubuntu WSL2 build evidence is recorded in `.work/vm-results/ubuntu-wsl.md`.
  AppImage/DEB packaging, WSLg CDP screenshots, a local 1.0.0 -> 1.1.0 DEB
  handoff, uninstall-preserving-QA-data, non-root 56/56 smoke, and a real UI
  terminal click passed. Fresh UI persistence/search/checklist controls were
  not exposed after setup was skipped.
- A live local Ollama run killed the primary `qwen2.5-coder:1.5b` server
  mid-stream, recovered on a second local server, and passed DNS-failure and
  30-second-timeout checks. The pre-existing server on port 11434 was not
  touched; raw evidence is `.work/vm-results/failover-live.json`.
- The latest human-style VS Code run completed three real TypeScript edits,
  bridge export, and local Ollama ghost text. Evidence and latency details are
  recorded in `.work/vscode-manual-check.md`.
- Fresh packaged Playwright UI evidence shows chat-input and saved-chat search
  controls after setup is skipped. The optional checklist is intentionally
  modal-gated; a separate human run consented, entered a fixture SHA-256,
  started download, and cancelled it successfully.
- `C:\vd-vms\D-CLEANUP.ps1` is a dry-run-by-default preview script sourced only
  from the read-only D: scan. It has not been run and never targets `D:\PIT` or
  the PIT Agent source.
- A manual macOS-only build is available from `.github/workflows/mac-build.yml`.
  It is workflow-dispatch only and deliberately unsigned.
- Disposable checks and packaging remained above the 20 GB C: safety floor;
  final free space is reported with the handoff.
- Local updater QA built an isolated 1.0.0 package, served the 1.1.0 feed from
  `127.0.0.1`, verified update-available/downloaded/install states, retained
  `settings.json` and a saved chat, and then uninstalled the app while keeping
  that user data. The opt-in `VD_AGENT_UPDATE_URL` feed override is intended
  for local QA and never changes the default GitHub release feed.
- Trust/depth packaged Windows smoke remained **56/56**. The 5,000-file index
  benchmark recorded **17,125 ms initial**, **3,366 ms incremental**, and
  **5,000 reused files** in the current Windows run. Human-style evidence
  recorded visible setup skip, successful Help → Diagnostics copy after the
  desktop clipboard IPC fix, index/safe-change keystrokes, and a forced restart
  followed by diagnostics. Resume-button discovery remains open.

## Packaging truth

The packaged app contains the PIT Agent runtime, bridge VSIX, editor assets,
terminal native dependency, and updater. It does **not** contain VS Code,
Ollama, downloaded models, provider accounts, or credentials. See
`docs/PACKAGED_CAPABILITIES.md`.
