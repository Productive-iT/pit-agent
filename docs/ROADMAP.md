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

1. **`#93` — Agent checkpoint and undo timeline.** Per-edit snapshots plus a timeline UI in Sessions and Tasks. The open PR is pending review and merge.
2. **`#80` + composer and empty-state UX polish.** Regenerate and edit sent messages, remove leftover `@query` text after a file pick, show `@web` in the `@` menu, wire the empty-state **This PC** button, and expose quick actions cleanly.
3. **`#82` — Per-repo `.agents/mcp.json` loader.** Off by default, with one-time per-repo approval.
4. **Remaining `1.5.0` issues (`#81`, `#83`–`#92`, `#96`, `#97`).** Then run full combined QA and ship a single `1.5.0` release.
5. **`1.6.0 / Next`.** The 10 planned desktop-agent items below.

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

### Open

| Issue | Area | Item |
|-------|------|------|
| #80 | Chat | Regenerate and edit committed messages (branching) |
| #81 | Chat | Named personas on top of the system prompt and rules |
| #82 | MCP | Load `.agents/mcp.json` with one-time per-repo approval, off by default |
| #83 | Chores | Drop the unused markdown renderer dependency; Monaco bundle budget |
| #84 | Editor | Command palette (`Ctrl+Shift+P`) and quick-open (`Ctrl+P`) |
| #85 | Editor | Split editor panes |
| #86 | Editor | Inline completions (ghost text) |
| #87 | Editor | `Ctrl+K` edit selection with diff preview |
| #88 | Agent | Local semantic codebase index |
| #89 | Chat | `@`-mentions for files, symbols, folders, and git diff |
| #90 | Chat | Folders and pinned conversations |
| #91 | Chat | Side-by-side model compare |
| #92 | Workspace | Multi-root workspaces |
| #93 | Agent | Checkpoint and undo timeline |
| #96 | Security | Opt-in sandbox for the live integrated terminal (PTY) |
| #97 | Reliability | Queued shared-state replay must skip destroyed sender windows |

**Pending merge:** #93 (Checkpoint and undo timeline) is implemented in open PR #105 and listed under 1.5.0 in `CHANGELOG.md`. Move it to Merged after the PR merges.

**Overlap note:** PIT Agent already has a command palette on `Ctrl+P`, `Ctrl+K`, and `Ctrl+Shift+P` (opens in commands mode; press Tab to switch to the file list), and `@`-mentions for workspace files, folders, and connected connectors. Issues #84 and #89 cover only the remaining work (a dedicated quick-open mode and the full editor command set for #84; symbol and git-diff context, `@web` in the menu, and the composer mention fix for #89). Do not duplicate what already exists.

## Existing features to enhance (verified)

These are current rough edges in existing or in-progress features. Each item was checked against the code in this repository.

- **Checkpoints (`#93`).** On `main`, a pre-edit snapshot fires only on the first write per session, and there is no timeline UI yet. The open PR adds per-edit snapshots and the Sessions/Tasks timeline.
- **Command palette and quick-open (`#84`).** `Ctrl+P`, `Ctrl+K`, and `Ctrl+Shift+P` all open the palette in commands mode. File search is a plain substring match capped at 30 results, with no recently used boost, and there is no separate quick-open mode.
- **`@`-mentions (`#89`).** Picking a file leaves the typed `@query` text in the composer. `@web` is not in the `@` menu. Symbol mentions, git diff context, and a token budget are missing.
- **Empty-chat onboarding.** Only 4 of 10 quick actions render, and the **This PC** button has no click handler.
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
