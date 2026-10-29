# PIT Agent parity audit

Audit baseline: `feat/parity-audit` at `da7a457`.

Status meanings: HAVE means the capability is implemented in the current code; PARTIAL means there is a working slice but a stated parity or safety edge is missing; MISSING means no matching implementation was found. Line references are from the audit baseline.

| Area | Capability | Status | Evidence and gap |
|---|---|---|---|
| A Core loop | File read/edit/create with per-hunk diff accept/reject | PARTIAL | `electron/handlers/tools.ts:193-226` previews whole file proposals; `src/components/CodeEditor.tsx:662-694` accepts/rejects inline hunks and `src/components/GitPanel.tsx:455-475` stages/discards Git hunks. Agent file proposals do not have per-hunk review. |
| A Core loop | Terminal execution with approval and allow/deny policy | PARTIAL | `electron/toolPolicy.ts:23-42,105-149` and `electron/handlers/tools.ts:156-208` provide approvals and restricted mode. Destructive commands are not always blocked when restricted mode is off, and edited approvals need a second complete policy check. |
| A Core loop | Visible live plan/todo | HAVE | `src/components/TaskPanel.tsx:81-203` renders task, verification, tool and checkpoint state; `src/lib/agent.ts:91-95` directs task planning. |
| A Core loop | Checkpoints and one-click undo | HAVE | `electron/checkpointStore.ts:57-185` creates, finalizes, validates and restores bounded snapshots; `src/components/SessionsPanel.tsx:62-81` exposes restore with confirmation. |
| A Core loop | Automatic test/lint-and-fix loop | MISSING | `src/lib/agent.ts:91-95` requires verification guidance, but no bounded automatic test-fix loop owns retries and stopping criteria. |
| B Context | Codebase index/search | HAVE | `electron/repoIndex.ts:1-330`, `electron/repoPlanner.ts:1-113`, and the `repo_search`/`repo_map` tools in `src/types/index.ts:325-345`. |
| B Context | @-mention files, folders and docs | PARTIAL | `src/components/ComposerAddMenu.tsx` and `src/lib/composerAddMenu.ts:1-140` attach workspace files and filter protected names; there is no general document/rules mention resolver. |
| B Context | Project rules file (`AGENTS.md`) | PARTIAL | `src/lib/agent.ts:42-95` accepts custom rules and asks for repo context, but no dedicated AGENTS.md discovery/injection path was found. |
| B Context | Persistent memory | HAVE | `electron/projectMemoryStore.ts:1-180` and `electron/handlers/workspaceState.ts:5-37` persist project memory and notes. |
| B Context | Auto-compaction and context meter | HAVE | `src/lib/chatControl.ts:1-80`, `src/components/AgentChat.tsx:1000-1040`, and the chat-control tests implement estimates, thresholds, compaction and fork flows. |
| C Models/tools | Per-chat model picker | HAVE | `src/components/ComposerControls.tsx` and `src/components/AgentChat.tsx:460-520` expose model, budget and provider controls. |
| C Models/tools | BYO API keys in OS credential storage | PARTIAL | `electron/handlers/settings.ts:1-110` uses Electron safeStorage when available; `docs/PRIVACY.md` and the settings fallback document plaintext Linux storage without a keyring. |
| C Models/tools | Local models through Ollama | HAVE | `electron/ollamaModels.ts:1-160`, `electron/handlers/settings.ts:257-268`, and `src/components/SettingsPanel.tsx` support local model discovery and setup. |
| C Models/tools | MCP client over stdio and HTTP | MISSING | No MCP client transport or MCP tool registry was found under `electron/`, `src/`, or `vscode-extension/`. |
| C Models/tools | Browser and screenshot tool | HAVE | `electron/browserTool.ts:1-170`, `electron/browserToolValidation.ts:1-140`, and the `browser` tool definition in `src/types/index.ts:425-433` provide opt-in bounded page inspection and screenshots. |
| D Workflow | Git panel with branch/worktree/commit/PR draft | PARTIAL | `electron/handlers/git.ts:45-265` and `src/components/GitPanel.tsx:1-490` cover status, diff, stage, commit, branches and stash; PR creation/worktree management is not a complete in-app flow. |
| D Workflow | Parallel background agents on separate worktrees | PARTIAL | `src/lib/agent.ts` and team settings support multi-agent roles and token budgets, but no separate worktree lifecycle is connected to those agents. |
| D Workflow | Resumable, searchable, exportable chats | HAVE | `electron/conversationStore.ts:1-260` persists sessions; `src/components/SessionsPanel.tsx:1-220` supports resume, search, rename, pin, export, import and delete. |
| E Trust | Token/cost per chat | PARTIAL | `src/lib/chatControl.ts:1-80` estimates tokens and `src/store/index.ts:470-510` stores usage summaries; provider cost accounting is not present. |
| E Trust | Secret masking and log redaction | HAVE | `electron/conversationStore.ts:1-45`, `electron/agentCommandRunner.ts:1-90`, `electron/agentActivityBridge.ts:1-70`, and `src/lib/agentActivity.ts` redact bounded persisted and streamed content. |
| E Trust | Durable audit log of every action | MISSING | `electron/diagnostics.ts` records diagnostics events, but no separate action audit stream records tool requests, approvals, blocks and outcomes. |
| E Trust | Verified auto-update end to end | PARTIAL | `electron/handlers/updates.ts` and `scripts/release-update-preflight.mjs` cover update checks and fixtures; a verified organization feed and clean-machine end-to-end install proof are not present here. |
| E Trust | Code signing | MISSING / report-only | `package.json:117-144` explicitly disables executable signing. Certificates and notarization require external accounts/certificates and are outside this no-spend phase. |

## Phase 1 findings

The implementation work in this branch is limited to safety: make destructive command denial unconditional, re-run policy after an approval edit, add a bounded redacted action audit log, and cover these boundaries with unit and Electron tests. No model, UI, MCP, workflow or packaging feature is changed in phase 1.
