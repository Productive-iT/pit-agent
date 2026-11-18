<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# 1.4.0 release blockers (owner: Virender)

1.4.0 ships only after every milestone item is done and tested together. This prep PR bumps the version and docs; it does **not** tag, build installers, publish, or upload the update feed.

## Blocking issues

| Issue | Owner | What remains |
|-------|-------|--------------|
| [#64](https://github.com/Productive-iT/pit-agent/issues/64) Windows signing | Virender | Code-signing certificate and `CSC_*` / related env vars on the build machine. Values must **never** be committed to the repo. |
| [#65](https://github.com/Productive-iT/pit-agent/issues/65) macOS packaging | Virender | Notarization, Intel + Apple Silicon installer QA, and a live **macOS `sandbox-exec`** terminal-sandbox check (still NOT CHECKED). |
| [#66](https://github.com/Productive-iT/pit-agent/issues/66) Microsoft 365 sign-in | Virender | Azure app registration and end-to-end Graph connector sign-in with a real tenant. |
| [#67](https://github.com/Productive-iT/pit-agent/issues/67) Final QA | Virender | Items below. |

## #67 final-QA checklist

- [ ] Live scheduled-approval focus stays in the dialog during a streaming chat
- [ ] Setup checklist Escape permanently dismisses it (decide whether to keep that behaviour)
- [ ] Window-level dialog key listener behaviour with stacked dialogs
- [ ] Model picker `aria-modal` without a backdrop or outside-click close
- [ ] `isExternalWebUrl` allows any http(s) — consider narrowing the allowlist
- [ ] Support link click works in a packaged install
- [ ] AppImage size (~563 MB) acceptable for release
- [ ] userData folder is still named `VD Agent` while the product is `PIT Agent` (confirm intentional)
- [ ] Paid OpenRouter ping + 10-task bench (needs Virender's OK; paid calls)

## Already prepared in-tree

- Version `1.4.0` in `package.json` / `package-lock.json`
- Changelog section `1.4.0 (unreleased)`
- Support URL, Linux AppImage / Node docs, default update feed docs
- Terminal sandbox verification (#68), a11y (#69), updater await-download (#59), OpenRouter persist (#47)
