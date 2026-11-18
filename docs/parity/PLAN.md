# PIT Agent parity plan

This plan is ordered and intentionally staged. Each phase has its own tests and review gate; phase 2 does not begin until phase 1 is accepted.

## Phase 1 — Safety

Scope: enforce immutable destructive-command denial, keep approvals at the main-process policy boundary, revalidate edited approvals, add redacted bounded action auditing, and preserve checkpoint/undo safety.

Files: `electron/toolPolicy.ts`, `electron/handlers/tools.ts`, new `electron/auditLog.ts`, `electron/preload.ts` only if audit viewing is later exposed, and focused tests under `electron/__tests__/`.

Tests: destructive commands with quoting/chaining variants; plan/ask/review write blocks after edited approval; path revalidation after multi-file approval edits; audit log redaction, bounds and persistence; checkpoint restore refusing post-edit drift; Electron flow proving the blocked command never reaches the runner.

Risks: false positives in the immutable denylist, audit files growing without a cap, and accidentally logging paths or secrets. Keep the denylist conservative, cap records/bytes, and log only safe metadata.

Acceptance: every destructive pattern is blocked before execution, every edited proposal is rechecked, every tool request produces a bounded redacted audit record, existing checkpoints remain safe, lint/typecheck/tests/smoke pass, and no internal IDs change.

## Phase 2 — Core loop

Scope: per-hunk agent patch review, explicit accept/reject state, visible plan/todo transitions, checkpoints tied to edits, and a bounded test/lint-and-fix loop.

Files: `electron/patchPreview.ts`, `electron/handlers/tools.ts`, `src/components/DiffViewer.tsx`, `src/components/TaskPanel.tsx`, `src/lib/agent.ts`, and their tests.

Tests: accept/reject individual hunks, stale-hunk protection, plan-to-execution transitions, retry cap and stop-on-success/failure behavior, Electron review flow.

Risks: partial patches leaving files inconsistent and retry loops spending tokens. Require exact old content, transactional application where possible, and a hard retry/token cap.

Acceptance: users can review each agent hunk, reject one without losing others, see the plan live, undo safely, and run a bounded verification repair cycle.

## Phase 3 — Context

Scope: ranked semantic index, workspace @-mentions for files/folders/docs, AGENTS.md discovery, persistent project memory, and automatic context compaction.

Files: `electron/repoIndex.ts`, `electron/repoPlanner.ts`, `electron/projectMemoryStore.ts`, `src/components/ComposerAddMenu.tsx`, `src/lib/chatControl.ts`, `src/lib/agent.ts`, and context tests.

Tests: index invalidation/ranking, safe mention filtering, rules precedence, memory migration, compaction preservation and context-budget behavior.

Risks: leaking secrets into context, stale index results, and unexpectedly large prompts. Reuse current protected-path filters, show index age, cap injected content, and keep full chats recoverable.

Acceptance: relevant workspace context is found quickly, rules are applied deterministically, mentions are explicit, and long chats remain resumable without silent data loss.

## Phase 4 — Models + MCP

Scope: provider capability registry, model health/routing, OS credential-store hardening, and an explicit MCP client for stdio and HTTP with approval boundaries.

Files: `electron/handlers/ai.ts`, `electron/handlers/settings.ts`, `electron/privateEnv.ts`, new MCP transport/registry modules, `src/components/SettingsPanel.tsx`, `src/types/index.ts`, and tests.

Tests: model failover, expired-key rotation, local/provider selection, MCP schema validation, transport timeout/cancel, secret redaction and approval for MCP actions.

Risks: third-party tool permissions and provider data leakage. Default MCP off, require per-server trust, allow-list methods, and never persist raw credentials in tool payloads.

Acceptance: users can opt into supported providers and MCP servers with clear trust boundaries and deterministic failover.

## Phase 5 — Workflow

Scope: complete Git branch/worktree/commit/PR-draft flow, parallel agents on isolated worktrees, and searchable/resumable/exportable chat improvements.

Files: `electron/handlers/git.ts`, `electron/main.ts`, `src/components/GitPanel.tsx`, `src/components/SessionsPanel.tsx`, conversation stores, and worktree orchestration modules.

Tests: throwaway-repo Git flows, no default-branch writes, isolated agent worktrees, cancellation/recovery, chat search/export/import and parent/fork invariants.

Risks: data loss, conflicting worktrees, and accidental remote writes. Require explicit remote actions, never force-push, keep user data immutable, and test in fixtures only.

Acceptance: complex tasks can be split and resumed with inspectable Git and chat state, without silently mutating the default branch.

## Phase 6 — Polish

Scope: provider-aware cost/token meter, verified updater source and signatures, release diagnostics, and final performance/accessibility polish.

Files: `src/lib/chatControl.ts`, provider metadata, `electron/handlers/updates.ts`, release scripts, settings UI and docs.

Tests: cost estimates by provider, updater feed/hash/signature checks, clean-profile install/update, performance budgets, accessibility and theme checks.

Risks: inaccurate cost data and false update trust. Label estimates, require signed/hashed metadata, and keep unsigned builds clearly marked.

Acceptance: users can understand resource use and update provenance, with reproducible release evidence and no unexplained trust gaps.

## Phase 6 completion

- Durable redacted action audit: implemented in `electron/auditLog.ts`, exposed in
  Settings with JSONL export, bounded to 2,000 entries/1 MB, and covered by
  persistence, redaction and rotation tests.
- Token and cost estimates: implemented with the editable local pricing table in
  `src/lib/costTable.ts`; session usage is persisted and the UI labels values as
  estimates. No network pricing lookup is performed.
- Updates: the default is the public Productive IT feed at
  `https://productiveit.in/downloads/pit-agent/`; `VD_AGENT_UPDATE_URL` remains
  an explicit override. A loopback fixture verifies `1.2.0` metadata moving to
  `1.2.1-test` for Windows, macOS and Linux metadata names.
- Accessibility (keyboard / labels / focus): icon-only controls and filter inputs
  gained `aria-label`s; file tree rows and terminal tabs are keyboard-reachable;
  shared `attachDialogFocus` covers Escape, Tab wrap, and focus return for the
  model picker, prerequisite setup, and scheduled-task approval overlays;
  global `:focus-visible` rings use `--focus-ring`. Unit coverage for Escape /
  focus return is in `layoutShell.test.tsx`, `components.test.tsx`, and
  `dialogFocus.test.ts`.
- Accessibility (NOT CHECKED): full automated contrast sweep across every theme
  token pair; screen-reader / VoiceOver / Narrator pass; macOS VoiceOver.
- Signing: still MISSING by design. `docs/parity/SIGNING.md` and the existing
  preflight document the environment hooks, but no certificate or notarization
  account is supplied and unsigned builds remain the default.
