<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# Changelog

- PIT Agent is the current product name; formerly VD Agent.

All notable changes to PIT Agent are documented here.

## 1.5.0 (in progress)

Version 1.5.0 is in progress on `main`. It ships only after all scoped work is complete and tested together. See `docs/ROADMAP.md`.

### Added
- Renderer file mutations (write, create, rename, delete) are limited to the active workspace root with path normalization and symlink/`..` escape checks; workspace switches confirm and refuse untrusted saved paths (#75, PR #94).
- Integrated terminal secret env filter: the opt-in **Hide secrets from integrated terminal** setting (`terminalFilterEnv`, off by default) strips environment variables matching token/secret/password/key/credential at PTY spawn. Sandboxed terminals always filter these variables (#76, PR #95).
- Multi-root workspaces (#92, PR #122): up to 10 roots per workspace with `workspace.json` persistence (schema version, atomic writes, corrupt file never overwritten), legacy single-path workspaces load as one root, add/remove root with realpath and nesting/drive-root rejection, one containment guard for fs/git/agent tools/terminal cwd/mentions/checkpoints/search, per-root file tree nodes, search hits labeled with their root, root badges in editor tabs, per-root semantic index and `@codebase` merge, and per-root diff mentions with `git diff --relative`.
- Opt-in sandbox for the integrated terminal (#96): new `terminalSandbox` setting (`off` default, `auto`, `docker`, `bwrap`, `wsl-bwrap`, `sandbox-exec`). `off` keeps the legacy PTY spawn unchanged; sandboxed shells run in Docker (`run -it --rm`, `pit-term-<pid>-<runId>-<id>`), Linux bubblewrap, WSL + bubblewrap, or macOS `sandbox-exec` with workspace-root-only mounts (agent commands: one root at `/workspace`, several roots at `/workspace/<rootName>-<pathHash>`; the terminal: each root at `/workspace/<rootName>-<pathHash>`, where `<pathHash>` is a short hash of the full root path so a root keeps the same mount when the root order changes), network off, filtered env, no host home mount, no `--privileged`, and no Docker socket. Unavailable backends, Windows Job Object, and `none` fall back to the normal shell with a visible `Not sandboxed: <reason>` banner; a missing primary workspace root folder shows a `Workspace folder not found: <path>` banner and the terminal opens in another existing root (or the home folder); running terminals show a yellow notice line and a warning banner above the terminal when their workspace root is removed or the primary root changes; the banner stays visible for that tab, and new terminals open in the new primary root; the settings page lists detected backends; containers are removed on close and app quit, scoped to this app run so live containers of another running instance are kept, and stale `pit-term-*` containers whose owning app process is gone are removed on start. Real backend tests (`electron/__tests__/terminalSandboxReal.test.ts`) run a real PTY on each available isolated backend (Docker, WSL + bubblewrap, Linux bubblewrap, macOS `sandbox-exec`), with a `sandbox-real` CI job on Linux and macOS and a `sandbox-real-windows` CI job on Windows with WSL Ubuntu and bubblewrap; both CI jobs set `PIT_SANDBOX_REAL_REQUIRE=1` so a missing isolated backend fails the job instead of passing with a skipped suite; WSL detection decodes the UTF-16LE distro list and allows a cold start, and the macOS profile uses resolved paths with reads limited to system paths, `/private/etc`, `/dev`, workspace roots and temp, and writes limited to roots, temp, `/dev/null` and `/dev/tty`.
- Code explorer uses a lazy nested tree: folders load children on demand, each folder page loads 200 entries plus **Show more**, symlinked folders are shown but not expandable, and the tree supports ARIA tree keyboard navigation (#77, PR #98).
- Editor keeps per-tab buffers with separate undo history and dirty state, **Save all** saves every dirty tab, and closing a tab or the window prompts before dropping unsaved changes; explorer rename retargets the open tab, and deleting an open file prompts first (#78, PR #99).
- Workspace **Search** panel with search and replace: regex, case, whole-word, and include/exclude globs; main-process search respects `.gitignore` and lists skipped binary/large files; preview is grouped by file with per-match checkboxes and before/after lines; replace selected, all-in-file, or all with confirmation; open tabs edit as unsaved buffers, closed files are written through the workspace guard, files changed since the search are skipped, CRLF/LF and BOM are preserved, and disk replacements can be undone from the session (#79, PR #100).
- Agent checkpoints and undo timeline: a separate pre-edit checkpoint is stored before every agent write, edit, multi-file edit, and delete, with a concise label, timestamp, file list, and finalized status; unfinished checkpoints are discarded when a tool fails. Sessions show a newest-first **Checkpoint timeline** with expandable file lists and per-checkpoint **Restore** with confirmation and clear feedback. Restore follows the active workspace guard (#75) and refuses files changed after the agent edit instead of overwriting user edits. Retention keeps 20 checkpoints per session with 2 MB per file and 12 MB per checkpoint limits. Task reviews link to the checkpoint recorded for that task (#93).
- In-chat branching for sent messages: **Edit** on a committed user message re-runs from that point and **Regenerate** on an assistant reply creates a sibling reply without needing an error. Both add a sibling branch to the same chat and keep the earlier branch. A compact branch selector (`2 / 2`) switches branches, and branches plus the active branch are saved in the conversation record; older flat chats load as one Main branch. **Fork from here** stays a separate full-session fork (#80).
- Composer and empty-state polish: picking a file or folder from the `@` menu removes the typed `@query` text, `@web` is listed in the `@` menu and inserts `@web `, the empty-state **This PC** button opens the folder picker, and the remaining quick actions open from **Show all suggestions** (#80).
- Per-repo MCP config: the active workspace `.agents/mcp.json` is discovered in the main process with real-path containment, a 64 KB limit, and strict schema validation; repo servers are off by default and require one-time approval pinned to the workspace path and file SHA-256 hash. Approval becomes stale when the file changes, **Revoke** disconnects active repo servers and clears approval, repo servers coexist with manual Settings MCP servers under `repo.` IDs, and Settings labels repo-discovered servers `.agents/mcp.json` (#82).
- Local named personas: Settings → Context & Rules lets you create, edit, and delete named personas (`personas`, off by default), pick a global **Default persona** (`activePersonaId`), and bind a **Workspace persona** (`workspacePersonas`). Each chat stores its own persona choice (`personaId`) through the composer's **Active chat persona** selector, so changing it affects only that chat; chats fall back to the workspace persona, then the global default. The effective persona appends a labeled section on top of the base prompt, safety rules, workspace grounding, AGENTS.md rules, and custom rules without replacing them; with no persona selected the system prompt is unchanged. The persona also applies to the Analyst, Reviewer, Verifier, and Specialist roles in Smart and Agentic modes. On narrow windows the chat persona control is in the composer's **More** menu, and both the command palette and the Help settings guide include a **Personas** entry. Settings → Context & Rules shows a read-only **System prompt preview** of the composed prompt (base prompt, session, context rules, user rules, and persona), and warns when persona instructions contain override wording such as "ignore previous instructions" (#81).
- Split editor panes in the IDE window: **View → Split Right**, **View → Split Down**, and **View → Close Split** (also in the command palette) open a second editor pane, with a focused-pane outline and drag-and-drop of tabs between panes. Both panes share one tab list and one Monaco model per file, keep per-tab dirty buffers, and send `Ctrl+S`, `Ctrl+W`, editor commands, and the close prompt to the focused pane only; **Save all**, the per-tab close guard, and the main-process unsaved-close guard are unchanged. The limit is 2 panes max; split resets on restart. Autocomplete and diagnostics run in pane 1 only; both panes show the shared tab list (#85).
- Inline ghost-text completions in the editor: Settings → Context & Rules has two opt-ins, both off by default. **Inline suggestions** (`inlineSuggestionsEnabled`) shows ghost text from the active provider after a short pause; **Allow non-local inline providers** (`inlineSuggestionsAllowRemote`) is a separate opt-in before any hosted provider receives editor context, while local providers such as Ollama, LM Studio, and llama.cpp work with only **Inline suggestions**. Requests run in the main process (`ai:inlineComplete` / `ai:inlineCancel`) with a per-request cancel, a 3-second timeout, and a small output cap; only the last 4,000 characters before the cursor and the first 2,000 characters after it are sent. Files such as `.env*`, keys, certificates, SSH folders, and secret or credential files are excluded. One provider serves all languages and both split panes; `Tab` accepts the ghost text and `Esc` hides it (#86).
- Editor quick-open and full command palette: the existing palette gains a dedicated quick-open mode on `Ctrl+P` with fuzzy workspace-file search limited to the open workspace roots, recent files boosted to the top, a 100 ms filter debounce, and a capped, virtualized file list; `Ctrl+Shift+P` opens command mode directly and `Ctrl+K` keeps its toggle. The command list now includes Open File, Save File, Close Tab, Go to Line, Format Document, Toggle Sidebar, Toggle Terminal, Toggle Agent Chat, Settings, Help, and Personas with labels and shortcut hints. The palette exposes dialog, combobox, and listbox roles with `aria-activedescendant`, supports arrow keys, Enter, Tab, and Escape, shows a visible focus ring, and returns focus to the previous element on dismiss. In the IDE window, `Ctrl+B` toggles the explorer sidebar, `Ctrl+Shift+A` toggles the agent panel, and `Ctrl+G` does not open the git panel; the agent window keeps the existing `Ctrl+B`, `Ctrl+Shift+A`, and `Ctrl+G` panel shortcuts (#84).
- Chat folders and pinned conversations: the Sessions panel shows **Pinned** chats first, then folders (pinned first, collapsible), then **No folder**; a ⋯ menu and right-click menu offer **Pin / Unpin**, **Move to folder**, **New folder…**, **Rename**, and **Delete**, chats can be dragged onto folders or **No folder**, empty folders show **No chats**, and search covers all folders and pins with a folder badge on each hit. Folders and pins live in `<userData>/conversations/store.json` (`schemaVersion: 2`); an old store without `schemaVersion` loads as version 2 with no folders and nothing pinned, the original is backed up to `store.json.v1.bak` once before the first migrated write, and a corrupt or unknown store loads read-only with an error banner and is never overwritten. **Delete folder** defaults to keeping chats in **No folder**; **Delete folder and its chats** requires a second confirmation (#90, PR #120).
- Side-by-side model compare in the chat composer: Settings → Models → **Model compare** (`modelCompareEnabled`, off by default) shows a **Compare** button that opens a picker for 2-3 models (hard cap 3). Local models are loopback or built-in `pit_local`; if any pick is remote, one confirmation dialog lists the remote models with estimated cost or `unknown` and no request is sent until you confirm. `ai:compareStart` fans out in parallel through the same streaming client with one request id and `AbortController` per stream, a 120 s per-stream timeout, sender-scoped `ai:compareStream` events, and `ai:compareCancel` for **Stop all**; one failure does not stop the others and every model gets the same recent history and `@`-mention context. Panes show model name, streaming text, status, first-token and total latency, tokens, and cost when known; **Use this** appends the prompt and winner, switches the chat model to the winner, and keeps the other replies as a collapsed **Compared N models · used …** record on that message, saved in the conversation with secret redaction (#91, PR #121).

### Changed
- Removed the unused `react-markdown` dependency, its lockfile entries, and the dead `markdown-vendor` chunk rule in `vite.config.ts`; chat replies still render through the built-in markdown and syntax-highlighted code renderer. `npm run bundle:budget` passes with unchanged limits after the 1.5.0 editor work: Monaco/editor assets 2,738,413 bytes (limit 3,200,000) and Monaco worker assets 221,048 bytes (limit 350,000) (#83).
- `bundle:budget` now also checks the main renderer chunk (`VD_RENDERER_BUDGET_BYTES`, default 1,000,000), no longer counts app CSS as Monaco/editor assets, and runs in the CI verify job and `npm run verify` (#81 follow-up).

### Fixed
- Settings → Context & Rules **System prompt preview** now uses the same context and prompt builder as chat requests. It includes relevant memory notes (for the latest user message in the chat) and the local conversation summary, so the preview matches what the model receives (#81).
- Shared-state publish replay skips a queued publish when its sender window closed while the workspace trust dialog was open, and every `workspace:trust-rejected` send checks `isDestroyed()` first, so a closed sender causes no throw or unhandled rejection and a confirmed workspace switch is not reverted by a stale queued publish from the old workspace (#97).

## [1.4.0] - 2026-11-21

Released 2026-11-21 (tag `v1.4.0`). Windows and macOS signed builds, notarization QA, and live Microsoft 365 sign-in remain open (#64, #65, #66); unsigned builds can show OS first-launch warnings.

### Added
- OpenRouter keeps a paid model you selected and surfaces paid-failure cases clearly instead of silently falling back (#47).
- Support link in Settings → Help/Docs → About opens https://productiveit.in/support/ (#70).
- Terminal sandbox verification scripts and documentation for Windows Docker / Job Object and Linux bubblewrap (#68).
- Credential-ready Windows signing scripts (`electron:win:signed`, `electron:win:verify`) driven only by `CSC_LINK` / `CSC_KEY_PASSWORD` (or `WIN_CSC_*` aliases) (#64, #72).
- macOS packaging targets `dmg` and `zip` for both x64 and arm64, with Hardened Runtime and entitlements; notarization runs when `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` are set (#65, #72).
- Microsoft 365 sign-in is configurable via Settings or `PIT_M365_CLIENT_ID` / `PIT_M365_TENANT`, stays off by default, and uses clear timeouts when Microsoft is unreachable (#66, #72).

### Fixed
- Auto-update waits for the download to finish, shows live status in Settings, and offers **Restart to install** when ready (#59).
- Linux AppImage packaging is trimmed, keeps Chromium sandbox (no `--no-sandbox`), and sets `desktopName` for correct window grouping (#53, #55, #57).
- Workspace redirect guard requires a path separator so sibling folders that only share a string prefix are not treated as inside the workspace (#68).
- Keyboard focus, labels, and dialog Escape / focus-return behaviour across Settings, terminal tabs, file browser, and composer dialogs (#69).
- Setup checklist Escape closes without permanently dismissing; only the top dialog handles Escape; model picker is no longer marked modal and closes on outside click (#74).

### Changed
- Accessibility polish for 1.4.0: global `:focus-visible` rings and stable dialog focus when the parent re-renders (#69).
- Default update feed remains `https://productiveit.in/downloads/pit-agent/` with `VD_AGENT_UPDATE_URL` as an explicit override.

### Security
- Opt-in terminal sandbox backends: Linux bubblewrap verified; Windows Docker / Job Object documented and scripted (#68).

### Known limitations
- Windows and macOS signed builds, Gatekeeper/notarization QA, and live Microsoft 365 Connect still need Virender’s credentials (#64, #65, #66).
- macOS `sandbox-exec` terminal sandbox check is listed under packaging QA (#65) and is not claimed as verified on this release prep branch.

## [1.3.0] - 2026-10-29

### Parity and release
- Added opt-in safety controls, hunk review, visible plans, context indexing, project rules, memory, model/MCP support, Git workflow, background agents, durable audit history, local usage estimates and verified update-feed checks.
- Behavior changes remain opt-in unless explicitly described in Settings; existing IDs, storage locations and saved data are preserved.
- 1.2.0 users: install 1.3.0 manually once; auto-update works from 1.3.0.

## [1.2.0] - 2026-10-27

### Product identity and release quality
- Rebranded user-facing product surfaces, installer names, shortcuts, settings and documentation as PIT Agent by Productive IT.
- Preserved the `com.vd.agent` app ID and `%APPDATA%\VD Agent` data folder so existing installations upgrade in place without moving user data.
- Added the Productive IT logo/icon pipeline and hardened packaged smoke, security and dirty-close checks.
- Added System, Light, Dark, Pink Light and Pink Dark appearances with live switching and saved preferences.

## [Unreleased]

### Settings
- Reorganized desktop settings into searchable pages with grouped controls for appearance, agents, models, MCP, approvals, context, source control, updates, privacy, and help. Existing opt-in defaults and secure API-key handling remain unchanged.

### VS Code bridge
- Bumped the bundled bridge to 0.4.5. Patch previews now reject stale baselines instead of overwriting newer editor edits, and per-hunk rejection handles shifted lines and CRLF files correctly. Workspace index refreshes reuse unchanged files, and OpenAI-compatible `/v1` URLs work without duplication.
- Bumped the bundled bridge to 0.4.6. Native VS Code ghost-text autocomplete now registers explicitly for file-backed editors, and live QA verifies an Ollama completion can be shown and accepted with `Tab`.
- Bumped the bundled VS Code bridge to 0.4.4 with no-cost language-server completion fallback for inline suggestions, richer dependency/snippet workspace indexing, and native definition/references/rename commands exposed from the sidebar and editor context menu.

### Reliability
- Repo indexing reuses unchanged file data, excludes hidden files such as `.env`, and avoids forced rebuilds on watcher events. Bounded Vitest workers improve stability on Windows hosts.

## [1.1.0] - 2026-10-04

### Release
- Tagged releases still publish Linux, Windows, and macOS installers plus `SHA256SUMS.txt` when signing secrets are absent. Builds are signed when the secrets are present.

### Tools
- Removed tools that only returned setup steps: `web3_deploy`, `web3_contract`, `web3_ipfs`, `comfyui_workflow`, and the Runway/Kling video options. Wallet balance and explorer lookup stay. The welcome screen no longer has a Web3 tools button.

### Providers
- Removed unofficial proxies from the catalog, including gpt4free, ChatGPT-to-API, and Discord-run resellers. Saved settings drop those entries on load. Official APIs and local servers remain.

### Security
- Approval prompts show the full shell command in a scrollable window.
- Gemini image analysis sends the API key in a request header.
- Decrypted provider keys stay in the main process. The UI only learns that a key is saved.
- Packaged builds no longer read `.env.local` from beside the executable. Set `VD_AGENT_ENV_FILE` for an explicit path.

### Docs and defaults
- New installs use the Ollama model `qwen2.5-coder:7b`. Existing saved settings keep their current model.
- The terminal docs match the app: PowerShell on Windows, bash on macOS and Linux.

### Development requirements
- Node.js 22.19 or newer is required. Node.js 20 cannot install the pinned `undici` 8 release. `node-pty`'s install script is allowed explicitly, and Linux still compiles that module with node-gyp.

### Archive workflows, reliability, and diagnostics
- Added safe ZIP inventory and extraction tools with path, symlink, overwrite, entry-size, and total-expansion protections, plus checkpoint rollback for extracted files.
- Added agent guidance for inspecting every archive source and producing traceable, schema-checked CSV instead of blindly merging incompatible records.
- Added an opt-in local diagnostics export containing runtime metadata and aggregate health counts while excluding keys, chats, filenames, workspace paths, and source code.
- Hardened local persistence with unique atomic temp files and serialized writes per conversation, including stress coverage for concurrency, backups, redaction, history limits, and malformed resume metadata.
- Expanded the golden evaluation dataset to 81 mapped cases, including 20 real-user prompts, and raised the release gate to 302 unit tests and 49 Electron smoke checks.
- Added opt-in hosted eval JSONL export for LangSmith/Arize-style dashboards. It never uploads by default, writes ignored local artifacts, and documents safe environment variables without committing secrets.
- Added versioned release-note extraction plus stronger release checklist coverage for portable app QA, installer QA, update QA, checksums, and signing status.
- Reduced the lazy Monaco editor bundle by importing Monaco's ESM editor API with selected language contributions instead of the broad all-language package import.
- Tightened replies from live Groq/OpenRouter trials: provider-native and known bare-JSON tool calls are normalized and executed, generic task deflections and false context denial get one corrective retry, obvious action narration is removed, and handoff acknowledgements stay concise.
- When a provider exposes strong models, tiny fallbacks are skipped so VD can move to another strong configured free provider instead of accepting a low-quality generic answer.
- Added adaptive Multi-Agent Team Mode for normal chat: Analyst, tool-enabled Executor, evidence-based Reviewer, one bounded repair pass, and final Verifier. Specialist calls can use different configured free providers, only the Executor may mutate the workspace, malformed reviews fail safely to the executor answer, Stop is honored between roles, and the Agent header wraps its controls cleanly in split view.

### Resume, safety, and usability
- Conversation schema v2 persists workspace, task, terminal, tool, model, project-memory, verification, and checkpoint state; previous valid saves are retained as recovery backups.
- Agent file tools create bounded pre-edit checkpoints, with one-click restore from Sessions.
- Sessions can be searched, renamed, pinned, exported, and imported.
- Risky tools use native approval dialogs, and agent writes outside the open workspace are blocked in the main process.
- Older chat context receives a local rolling summary, while deterministic project memory refreshes from repository metadata and instructions.
- Provider and model routing learns locally from success, failure, task type, and latency, with cooldowns for repeatedly failing providers.
- Added verified updater wiring, update controls, code-signing-aware cross-platform CI/release workflows, and zero-vulnerability dependency upgrades (Electron 44, Vite 7, Electron Builder 26).

## [1.0.1] - 2026-09-30

### Branding
- Consistent **PIT Agent** / **VD** branding across the app title, package metadata (`vd-agent`, `com.vd.agent`, product name `PIT Agent`), build scripts, and docs.

### Agent behaviour
- Rewrote the system prompt as a senior engineering assistant. It inspects before claiming, challenges weak or risky requests, verifies with commands before reporting success, states risks and tradeoffs, and asks before destructive actions.
- Fixed the tool-call format shown to the model. It previously rendered with stray backslashes.
- Tool-call parsing tolerates CRLF and trailing whitespace. Hitting the 10-round limit is now reported in the chat.
- **Stop** cancels the in-flight request in the main process (`ai:cancel`) and skips remaining tool rounds.
- Fixed duplicated streaming tokens after switching panels. The stream listener now unsubscribes on unmount.
- System notices (errors, missing key) are no longer sent to the model as user messages.
- Tool descriptions for speech, video, and image analysis now match what the tools actually do.

### Answer quality
- The system prompt now sets explicit rules: no filler openers or closers, specific and critical answers, questions only when they change the work (at most two, each with a default), a clear report for every failed tool, and "Next steps:" when work remains.
- Tool paths now resolve against the open workspace, and `run_command` runs there by default. Previously they resolved against the app's own folder.
- `run_command` reports non-zero exits and timeouts as failures with the exit code, stdout, and stderr. Previously a failing command looked like a success, and stderr was dropped when there was stdout.
- Failed tool results reach the model labelled `FAILED`, with the arguments and a hint about the likely cause. Malformed tool blocks are reported back instead of silently ignored. Large results are truncated with a note.
- History sent to the model has a size budget, collapses earlier tool calls into short notes, and notes when the editor file in context was truncated.
- Replies are cleaned of stock openers and closers, outside code blocks only. An empty, filler-only, or looping reply gets one automatic retry, then a clear notice.
- A model that returns an empty reply (seen with reasoning models such as `gpt-oss-120b` on Groq) no longer ends the request; the next model is tried.
- A reply that claims edits, commands, or passing tests with no matching tool call in that request is challenged once, then flagged with a "Check this reply" notice.
- When every model on a provider fails, the first real error (usually the rate limit) is reported instead of the last fallback model's. Per-model `max_tokens` caps and models that need their terms accepted move on to the next model, and Orpheus text-to-speech models are no longer tried for chat.
- Fallback tells you which provider answered and stays on it for the rest of the request. When everything fails, the chat lists each provider's error with next steps. Missing-key, auth, and tool-round-limit messages also end with next steps.
- Fixed replies occasionally being cut off at the end, because the streamed copy was used instead of the complete reply.
- Fixed chat code blocks, including tool calls, showing stray highlighter markup such as `#98c379">`.

### Free API key model selection
- Discovers `/models` for OpenAI-compatible providers (8 s timeout, 10 min cache keyed by a hash of the key).
- Wider non-chat filtering: embeddings, rerank, moderation/guard, audio, speech, TTS, transcription, realtime, image, and video.
- Ranks by quality tier, then efficiency. Small variants of strong families are capped, and previews and reasoning-heavy variants are penalized. On OpenRouter, only `:free` models are used when listed.
- Treats live model discovery as the source of truth when it succeeds: new models are added to the provider's saved catalog, stale/deprecated IDs are removed, and the strongest live model becomes the default.
- Retries the next model on model-not-found, unsupported, 402/404/429/503/529, overload, capacity, and quota errors. Auth failures stop immediately, with no model or provider retry.
- Persists the working model to settings unless a model is pinned in the header. The header picker and Settings panel list discovered models for the active provider.
- Provider fallback uses only official free providers with keys (up to 4 total). Local servers and community proxies are never used implicitly.
- Provider error text has the API key redacted. Anthropic requests send the system prompt in the `system` field.

### Chat history
- Conversations auto-save (debounced) to `<userData>/conversations/<session-id>.json`, with a stable session ID so saves update one file.
- The latest chat is restored on startup. Sessions can be opened and deleted from the Sessions panel and the History popover. Deleting removes the file from disk.
- Atomic writes, path-safe session IDs, a tolerant loader for corrupt and legacy files, and redaction of configured API keys and common key formats.
- "Clear" is now **New chat**. The previous conversation stays in history.

### Settings and security
- Settings export no longer includes API keys. Import keeps locally stored keys.
- Providers added to the catalog appear in existing settings files automatically.
- Updated the Hugging Face endpoint (`router.huggingface.co/v1`), the Cohere OpenAI-compatible endpoint, and the Together default model.
- Toned down provider notes and marketing copy. Community proxies now show a privacy warning.

### Build and tests
- `Win/build.bat` and `Mac/build.sh`: ASCII output (fixed garbled characters), run from the repo root, read the version from `package.json`, and stop on test failures.
- Electron unit tests now run with `npm test`. Added tests for model ranking and filtering, error classification, provider chain, model persistence, settings export, the conversation store, and session auto-save.
- `.gitattributes` pins line endings for the build scripts.
- Fixed the built app failing to open a window: the ESM main process now derives `__dirname` from `import.meta.url`, and the preload is built as CommonJS (`preload.cjs`) so it loads in the sandbox.
- Added `npm run agent:evals`: a three-tier local agent-evaluation gate with a golden dataset, minimum unit/smoke count guards, trajectory checks, and real Electron visual smoke checks.

### UI fixes
- Auto-scrolling the chat no longer pushes the chat header off-screen.
- The sidebar version is read from `package.json`.
- External links, such as provider "Get API Key" pages, open in the system browser instead of a new app window, and the app window cannot navigate away from the app.
- Fixed the code editor never loading. Monaco was fetched from a CDN that the Content-Security-Policy blocks. It is now bundled with the app (lazy-loaded), so the editor also works offline.

### License and credit
- PIT Agent is now proprietary, source-available software owned by Virender Dhiman, under the new PIT Agent License. It is free to download and use, including for commercial work, but credit is required and it may not be resold, redistributed, rebranded, or hosted as a service.
- Source headers, docs, and package metadata reflect the new license. `package.json` is marked `private` and points to the correct repository.
- Third-party dependencies keep their own open-source licenses and notices. Those licenses cover the dependencies only.
- The Windows installer shows the license, and packaged builds include `LICENSE.txt`.
- Settings has an About card, and the chat welcome screen credits the author, with links to [virender.in](https://virender.in) and the GitHub repository.

### Documentation and release
- Rewrote the README for users: download and install, running from source, free API key setup, privacy and local data, and a plain-language license summary.
- New `docs/` folder with install, providers, privacy, security, troubleshooting, release checklist, and contributing guides. USAGE and ARCHITECTURE now point to them instead of duplicating content.
- Added `npm run smoke`, an end-to-end check of the built or packaged app that uses a throwaway profile, and `npm run checksums`, which writes `release/SHA256SUMS.txt`.
- Added `Linux/build.sh`. All three build scripts write checksums and warn when a build is unsigned. `Win/build.bat` enables executable signing when `CSC_LINK` is set.
- `build/` is no longer git-ignored, so app icons can be committed.

## [1.0.0] - 2026-08-22

### Initial Release

#### AI Agent
- Autonomous coding agent with streaming responses and tool calls for files, git, code search, web search, Web3, and media
- Multi-provider fallback
- Plan Mode (plan before executing)
- Multi-round tool execution
- @context mentions (@file, @folder, @web)
- Image paste (Ctrl+V) and drag-and-drop
- Token/cost estimates per provider
- Diff viewer for agent file edits
- Model quick-switch dropdown in the chat header
- Stop generation button
- Session save/load/export

#### AI Providers
- Provider catalog grouped as free, local, community, image/video, and paid
- API key encryption via the OS keychain (`safeStorage`)
- Provider search and filter in Settings
- Settings import/export

#### Code Editor
- Monaco editor with syntax highlighting
- Multi-tab editing, save and close
- Lazy-loaded

#### Git Integration
- Status, diff (unified and split view), commit, push, pull
- Branch manager (create, switch, delete)
- Stash operations

#### Terminal
- Multi-tab PTY terminal
- Integrated bottom panel with `Ctrl+`` toggle

#### File System
- File browser with directory tree
- Create/delete files, file and content search

#### UI/UX
- Dark theme
- Command palette (Ctrl+P)
- Keyboard shortcuts for panels
- ARIA labels and keyboard navigation

#### Security
- Content Security Policy headers
- API key encryption at rest
- Context isolation and sandboxed renderer

#### Developer Experience
- TypeScript strict mode
- Vitest unit and integration tests
- electron-builder packaging (NSIS, DMG, AppImage)
- Build scripts for Windows (.bat) and macOS (.sh)

### Built With
- Electron 31
- React 18
- TypeScript 5.5
- Vite 5.4
- Zustand 4.5
- Monaco Editor 0.50
- xterm.js 5.3
- simple-git 3.25
