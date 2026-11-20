<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# 1.4.0 release blockers (owner: Virender)

1.4.0 ships only after every milestone item is done and tested together. This prep PR bumps the version and docs; credential-ready packaging/M365 code is in tree. Do **not** tag, build installers, publish, or upload the update feed until the live signed / notarized / signed-in runs below pass.

Values for certificates, passwords, Apple IDs, and Azure IDs must **never** be committed. Use env var **names** only.

## Done in tree

| Issue | Status |
|-------|--------|
| [#61](https://github.com/Productive-iT/pit-agent/issues/61) Support URL | Done |
| [#62](https://github.com/Productive-iT/pit-agent/issues/62) Accessibility polish | Done |
| [#63](https://github.com/Productive-iT/pit-agent/issues/63) Terminal sandbox | Done (Linux bubblewrap verified; macOS `sandbox-exec` still a live-Mac check under #65) |

## #64 Windows signing

**Virender provides:** Windows Authenticode `.pfx` + password.

**Set (env var names):**

- `CSC_LINK` (or alias `WIN_CSC_LINK`)
- `CSC_KEY_PASSWORD` (or alias `WIN_CSC_KEY_PASSWORD`)

**Then run:**

```powershell
npm.cmd run release:signing -- --platform Windows --require-signing
npm.cmd run electron:win:signed
npm.cmd run electron:win:verify
```

See [signing-windows.md](signing-windows.md).

## #65 macOS packaging / notarization / QA

**Virender provides:** Developer ID Application `.p12` (or keychain identity), Apple ID, app-specific password, Team ID. Access to Intel and Apple Silicon Macs (or equivalent).

**Set (env var names) on a Mac:**

- `CSC_LINK` + `CSC_KEY_PASSWORD` (or `CSC_NAME`)
- `APPLE_ID`
- `APPLE_APP_SPECIFIC_PASSWORD`
- `APPLE_TEAM_ID`

**Then run (macOS only):**

```bash
npm run release:signing -- --platform macOS --require-official
npm run electron:mac
spctl -a -vv "/path/to/PIT Agent.app"
# Intel + Apple Silicon install/launch QA — see docs/macos-build.md
# sandbox-exec terminal sandbox check — still pending until run on a Mac
```

See [macos-build.md](macos-build.md).

## #66 Microsoft 365 sign-in

**Virender provides:** Azure app registration (public client), Application (client) ID, tenant id if not using `common`.

**Set (env var names):**

- `PIT_M365_CLIENT_ID`
- `PIT_M365_TENANT` (optional; defaults toward `common`)

**Then run:**

```powershell
# After setting the env vars, launch the app and Connect Microsoft 365 once
npm.cmd run electron:dev
```

See [m365-setup.md](m365-setup.md).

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
- Terminal sandbox verification (#68), a11y (#69), updater await-download (#59), OpenRouter persist (#47), Support URL (#70)
- Windows unsigned builds log a clear skip line; `electron:win:signed` + `electron:win:verify` — see [signing-windows.md](signing-windows.md)
- macOS `dmg`/`zip` × `x64`/`arm64`, Hardened Runtime, entitlements, notarize-when-env-present; `electron:mac` — see [macos-build.md](macos-build.md)
- M365 client/tenant from Settings or `PIT_M365_*`, off by default, timeouts + clear errors — see [m365-setup.md](m365-setup.md)
