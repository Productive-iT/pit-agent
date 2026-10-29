# PIT Agent parity audit

Audit baseline: `feat/parity-audit` at `da7a457`.

Status meanings: HAVE means the capability is implemented in the current code; PARTIAL means there is a working slice but a stated parity or safety edge is missing; MISSING means no matching implementation was found. Line references are from the audit baseline.

| Area | Capability | Status | Evidence and gap |
|---|---|---|---|
| A Core loop | File read/edit/create with per-hunk diff accept/reject | HAVE | Opt-in `hunkReviewEnabled` uses `electron/hunkReview.ts`, `electron/approvalPage.ts`, and the main-process approval boundary to accept/reject individual hunks with stale-content protection; existing editor/Git hunk controls remain. |
| A Core loop | Terminal execution with approval and allow/deny policy | HAVE | `electron/toolPolicy.ts` applies the immutable destructive-command denylist independently of restricted mode, normalizes quoting before matching, and keeps approval/revalidation at the main-process tool boundary. |
| A Core loop | Visible live plan/todo | HAVE | `src/components/TaskPanel.tsx` renders task, verification, tool, checkpoint, and live verification-repair transitions; `src/lib/agent.ts` directs task planning. The Phase 2 Electron flow verifies visible task updates. |
| A Core loop | Checkpoints and one-click undo | HAVE | `electron/checkpointStore.ts:57-185` creates, finalizes, validates and restores bounded snapshots; `src/components/SessionsPanel.tsx:62-81` exposes restore with confirmation. |
| A Core loop | Automatic test/lint-and-fix loop | HAVE | Opt-in `autoVerifyFix` discovers project `lint`/`test` scripts, runs them through the existing tool boundary, asks the agent to repair failures, and stops after three attempts in `src/lib/verificationLoop.ts` and `src/components/AgentChat.tsx`. |
| B Context | Codebase index/search | HAVE | `electron/repoIndex.ts:1-330`, `electron/repoPlanner.ts:1-113`, and the `repo_search`/`repo_map` tools in `src/types/index.ts:325-345`. |
| B Context | @-mention files, folders and docs | HAVE | `src/lib/contextMentions.ts` ranks safe workspace files, folders, documents, and `AGENTS.md` entries; `src/components/AgentChat.tsx` resolves the complete inventory instead of a fixed first-30 slice and keeps protected paths out. |
| B Context | Project rules file (`AGENTS.md`) | HAVE | `electron/workspaceRules.ts` discovers root and mentioned-scope `AGENTS.md` files locally, applies bounded redaction, and `src/App.tsx`/`src/lib/agent.ts` load and inject the result per workspace. |
| B Context | Persistent memory | HAVE | `electron/projectMemoryStore.ts:1-180` and `electron/handlers/workspaceState.ts:5-37` persist project memory and notes. |
| B Context | Auto-compaction and context meter | HAVE | `src/lib/chatControl.ts:1-80`, `src/components/AgentChat.tsx:1000-1040`, and the chat-control tests implement estimates, thresholds, compaction and fork flows. |
| C Models/tools | Per-chat model picker | HAVE | `src/components/ComposerControls.tsx` and `src/components/AgentChat.tsx:460-520` expose model, budget and provider controls. |
| C Models/tools | BYO API keys in OS credential storage | HAVE | `electron/handlers/settings.ts:89-101,300-304` refuses new keys unless safeStorage has a real OS backend, persists only `enc:` ciphertext, masks keys before renderer delivery, and keeps legacy ciphertext read-only for migration. `electron/__tests__/settingsSecureStorage.test.ts` covers unavailable and available stores. |
| C Models/tools | Local models through Ollama | HAVE | `electron/ollamaModels.ts:1-160`, `electron/handlers/settings.ts:257-268`, and `src/components/SettingsPanel.tsx` support local model discovery and setup. |
| C Models/tools | MCP client over stdio and HTTP | HAVE | `electron/mcpClient.ts` implements bounded JSON-RPC calls over shell-disabled stdio and HTTP with 1–60 second timeouts; `src/lib/mcpSettings.ts` validates credential-free server definitions; `electron/handlers/tools.ts` exposes list/call through the existing audit and approval boundary; Settings keeps MCP off by default. Unit and loopback Electron tests cover both transports, timeout and redaction. |
| C Models/tools | Browser and screenshot tool | HAVE | `electron/browserTool.ts:1-170`, `electron/browserToolValidation.ts:1-140`, and the `browser` tool definition in `src/types/index.ts:425-433` provide opt-in bounded page inspection and screenshots. |
| D Workflow | Git panel with branch/worktree/commit/PR draft | HAVE | `electron/handlers/git.ts` and `src/components/GitPanel.tsx` cover status, branch/worktree creation and removal inside `.pit-agent-worktrees`, stage/commit, protected push behavior, and draft PR creation through `gh` without force flags. |
| D Workflow | Parallel background agents on separate worktrees | HAVE | `src/lib/parallelAgents.ts` and `src/components/BackgroundAgentsPanel.tsx` give each opt-in role an isolated worktree branch, queued/ready/running/stopped status, and explicit stop/cancel; no default chat behavior changes. |
| D Workflow | Resumable, searchable, exportable chats | HAVE | `electron/conversationStore.ts:1-260` persists sessions; `src/components/SessionsPanel.tsx:1-220` supports resume, search, rename, pin, export, import and delete. |
| E Trust | Token/cost per chat | HAVE | `src/lib/chatControl.ts` estimates tokens and `src/store/index.ts` persists per-session usage; `src/lib/costTable.ts` and Settings provide a bounded editable local price table and label all values as estimates. |
| E Trust | Secret masking and log redaction | HAVE | `electron/conversationStore.ts:1-45`, `electron/agentCommandRunner.ts:1-90`, `electron/agentActivityBridge.ts:1-70`, and `src/lib/agentActivity.ts` redact bounded persisted and streamed content. |
| E Trust | Durable audit log of every action | HAVE | `electron/auditLog.ts` appends bounded redacted metadata, rotates by entries/bytes and survives restart; tool handlers record request/approval/block/outcome events, and Settings reads/exports the log without secrets. |
| E Trust | Verified auto-update end to end | HAVE | `electron/updateFeed.ts` validates HTTPS/public-feed selection and all three platform metadata names; the local fixture test verifies 1.2.1-test and `scripts/release-update-preflight.mjs` checks the public fallback. A hosted deployment remains an external release operation. |
| E Trust | Code signing | MISSING | Report-only: `package.json:117-144` explicitly disables executable signing. Certificates and notarization require external accounts/certificates and remain outside this no-spend phase. |

## Phase 6 final status

Phase 6 closes the remaining automatable parity items. Final counts are 22 HAVE,
0 PARTIAL and 1 MISSING: code signing remains intentionally report-only because
certificates and notarization accounts have a cost and are not present. Audit
events and usage estimates are opt-in UI views over existing state; the public
update feed is the default with `VD_AGENT_UPDATE_URL` retained as an explicit
override. No internal IDs or existing storage locations changed.

## Phase 1 findings

Phase 5 closes the workflow gaps without changing existing defaults: worktree-backed Git workflow controls, protected draft PR creation, parallel role workspaces, and redacted Markdown/JSON chat export are opt-in. Remaining trust and release gaps stay staged for phase 6.
