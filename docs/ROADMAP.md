<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# PIT Agent roadmap

This page tracks current release work. Each version ships once, only after all scoped work for that version is complete and tested together.

## Active build sequence (now working on)

This is the locked order for current work. Finish each step before starting the next.

1. **`#93` — Agent checkpoint and undo timeline.** Per-edit snapshots plus a timeline UI in Sessions and Tasks. Merged in PR #105 (merge commit `0cc245c`). Done.
2. **`#80` + composer and empty-state UX polish.** Regenerate and edit sent messages, remove leftover `@query` text after a file pick, show `@web` in the `@` menu, wire the empty-state **This PC** button, and expose quick actions cleanly. Merged in PR #108 (merge commit `216a52c`). Done.
3. **`#82` — Per-repo `.agents/mcp.json` loader.** Off by default, with one-time per-repo approval. Merged in PR #109 (merge commit `76e6954`). Done.
4. **`#97` — Queued shared-state replay must skip destroyed sender windows.** Merged in PR #110 (merge commit `8a32722`). Done.
5. **`#81` — Local named personas on top of the system prompt and rules.** Merged in PR #111 (merge commit `73adbd7`). Done.
6. **Remaining `1.5.0` issues (`#83`–`#92`, `#96`).** Then run full combined QA and ship a single `1.5.0` release.
7. **`1.6.0 / Next`.** The 10 planned desktop-agent items below.

## 1.5.0 (in progress)

Version 1.5.0 is in progress on `main`. Release waits for all scoped items to be complete and tested together.

### Merged

| Issue | PR | Change |
|-------|----|--------|
| #75 | #94 | Workspace fs mutation gate: renderer writes, creates, renames, and deletes are limited to the active workspace root (path normalization, symlink and `..` escape checks), and workspace switches confirm |
| #76 | #95 | Opt-in terminal secret env filter: `terminalFilterEnv` strips credential-like env vars from the integrated terminal PTY; the integrated terminal is not sandboxed |
| #77 | #98 | Lazy nested explorer tree with expand-on-demand folders, paging, and ARIA tree keyboard navigation |
| #78 | #99 | Per-tab dirty buffers with separate undo history, real Save all, and a close guard for tabs and the window |
| #79 | #100 | Workspace search and replace with grouped preview, per-match selection, stale-file skip, line-ending/BOM preservation, and disk undo |
| #80 | #108 | In-chat branching for sent messages (edit and regenerate) plus composer and empty-state polish: `@query` cleanup, `@web` in the `@` menu, **This PC**, and quick actions |
| #81 | #111 | Local named personas composed on top of the system prompt and rules: per-chat, per-workspace, and global default persona with a Settings prompt preview and override warnings |
| #82 | #109 | Per-repo `.agents/mcp.json` loader with real-path containment, 64 KB limit, strict schema, one-time hash-pinned approval, and revoke |
| #83 | #112 | Drop the unused `react-markdown` dependency, remove the dead `markdown-vendor` chunk rule, and verify the Monaco bundle budget |
| #93 | #105 | Agent checkpoint and undo timeline: per-edit pre-edit checkpoints, Sessions/Tasks timeline, workspace-guarded restore with stale-file refusal |
| #97 | #110 | Queued shared-state replay skips destroyed sender windows and guards trust-rejected sends |
| #87 | #117 | `Ctrl+K` edit selection with diff preview: opt-in prompt bar at the selection or current line, streamed diff preview with per-hunk and bulk accept/reject, one undo stop per apply, stale-file refusal, and both editor panes |
| #88 | #118 | Local semantic codebase index: opt-in toggle with size cap and status in Context & Rules, local embedding model only (keyword fallback when missing), ~60-line chunks with overlap, Float32 vectors and manifest under `userData/semantic-index`, 2 s debounced incremental updates, Clear index, and `repo_search` semantic mode |
| #89 | #119 | Chat `@`-mentions: grouped fuzzy menu for files, folders, documents, rules, symbols, and git diff (working tree/staged/file), removable chips with kind/name/estimated tokens, mention budget (default 12,000 tokens) with trim note then send block, main-process guard rejecting outside-root and excluded files, folder tree + top files only, and `@codebase` only when the semantic index is enabled and ready (top 8 chunks) |

### Open

No open scoped items; #92 and #96 are implemented and pending merge below.

**Pending merge:** #92 (multi-root workspaces) is implemented on `feat/multi-root-92` in PR #122 (https://github.com/Productive-iT/pit-agent/pull/122), commit `064e403`, and listed under 1.5.0 in `CHANGELOG.md`. Move it to Merged after PR #122 merges.

**Pending merge:** #96 (opt-in sandbox for the live integrated terminal, PTY) is implemented on `feat/terminal-sandbox-96` in PR #124 (https://github.com/Productive-iT/pit-agent/pull/124), commit `7dfddcd`, and listed under 1.5.0 in `CHANGELOG.md`. Move it to Merged after PR #124 merges.

**Pending merge:** #90 (chat folders and pinned conversations) is implemented on `feat/chat-folders-90` in PR #120 (https://github.com/Productive-iT/pit-agent/pull/120), commit `74e45f2`, and listed under 1.5.0 in `CHANGELOG.md`. Move it to Merged after PR #120 merges.

**Pending merge:** #91 (side-by-side model compare) is implemented on `feat/model-compare-91` in PR #121 (https://github.com/Productive-iT/pit-agent/pull/121), commit `aba0403`, on top of PR #120, and listed under 1.5.0 in `CHANGELOG.md`. Move it to Merged after PR #121 merges (merge #120 first).

**Pending merge:** #86 (inline ghost-text completions) is implemented on `feat/inline-ghost-completions-86`, and listed under 1.5.0 in `CHANGELOG.md`. Move it to Merged after its PR merges.

**Pending merge:** #85 (split editor panes) is implemented on `feat/split-editor-panes-85` in PR #115 (https://github.com/Productive-iT/pit-agent/pull/115), commit `04f8012`, and listed under 1.5.0 in `CHANGELOG.md`. Move it to Merged after PR #115 merges.

**Pending merge:** #84 (dedicated quick-open and full command palette) is implemented on `feat/quick-open-command-palette-84` in PR #114 (https://github.com/Productive-iT/pit-agent/pull/114), commit `46d7783` (with prior commits `e4d1931` and `99c8fc1`), and listed under 1.5.0 in `CHANGELOG.md`. Move it to Merged after PR #114 merges.

**Overlap note:** PIT Agent already has a command palette on `Ctrl+P`, `Ctrl+K`, and `Ctrl+Shift+P`, and `@`-mentions for workspace files, folders, and connected connectors. #84 (pending merge) extends that existing palette instead of adding a second one: `Ctrl+P` opens quick-open in file mode (fuzzy search limited to the open workspace roots, recent files boosted, a 100 ms debounce, and a capped, virtualized list), `Ctrl+Shift+P` opens command mode directly, `Ctrl+K` keeps its toggle, and the palette gains the full app and editor command set with shortcut hints, accessibility roles, and focus return. Issue #89 covers only the remaining work (symbol mentions, git-diff context, and a token budget). Do not duplicate what already exists.

## Existing features to enhance (verified)

These are current rough edges in existing or in-progress features. Each item was checked against the code in this repository.

- **Command palette and quick-open (`#84`, pending merge).** On `main`, `Ctrl+P`, `Ctrl+K`, and `Ctrl+Shift+P` all open the palette in commands mode, and file search is a plain substring match capped at 30 results with no recent boost. The pending branch adds the dedicated quick-open mode, fuzzy recent-boosted file search, and the full editor command set.
- **`@`-mentions (`#89`).** Symbol mentions, git diff context, and a token budget are still missing.
- **Per-hunk review and connectors.** Per-hunk review is behind an opt-in toggle (`hunkReviewEnabled`, off by default). Slack, Notion, Filesystem, Fetch, and Microsoft 365 connectors are marked unverified; live Microsoft 365 sign-in waits on `#66`.

## 1.6.0 / Next (planned desktop-agent updates)

These items are planned, not implemented. Order is not fixed.

1. **On-demand local `SKILL.md` skills.** Load local skill files only when a task needs them, instead of putting every skill in each request.
2. **Lifecycle hooks (pre/post tool use, on-stop).** Let users attach local commands to tool-use and run-stop events, with explicit approval and timeouts.
3. **Background-agent and scheduled-task review queue with notifications.** Collect finished background and scheduled runs in one review queue and notify the user when output is ready.
4. **Side chat without polluting the main thread.** Ask quick side questions against the current context and keep those exchanges out of the main conversation history.
5. **Sandbox network-domain and filesystem allowlists.** Extend the optional command and terminal sandbox with per-workspace allowlists for network domains and file paths.
6. **Past-chat search as agent context.** Let the agent find and reuse relevant parts of earlier local conversations as context, with clear citations.
7. **In-app browser preview with element comments and visual inspect mode.** Preview a local web app in the app, point at an element, and send a comment about it to the agent.
8. **Opt-in plugin bundles combining skills, MCP servers, and hooks.** One local bundle can enable several extensions at once. Off by default; coordinate with #82 (per-repo MCP configuration and approval).
9. **Local-only dictation and voice input.** Speech-to-text input that runs on the local machine and never uploads audio.
10. **Multi-session and multi-workspace Agents overview.** One view of running sessions and open workspaces. Coordinate with #92 (multi-root workspaces).

## Release rule

Ship one release per version. Tag and publish a version only after all scoped work for that version is complete and tested together. Unsigned builds and live sign-in features stay marked as open or pending in `CAPABILITIES.md` until their credentials and QA are complete.
