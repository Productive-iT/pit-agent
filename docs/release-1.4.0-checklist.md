<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# 1.4.0 release blockers (owner: Virender)

1.4.0 ships only after every milestone item is done and tested together. Credential-ready code may land first; **do not** tag, publish, or upload the update feed until the live signed / notarized / signed-in runs below pass.

Values for certificates, passwords, Apple IDs, and Azure IDs must **never** be committed. Use env var **names** only.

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
# sandbox-exec terminal sandbox check — still NOT CHECKED until run on a Mac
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

## Already prepared in-tree (credential-ready)

- Windows unsigned builds log a clear skip line; `electron:win:signed` + `electron:win:verify`
- macOS `dmg`/`zip` × `x64`/`arm64`, Hardened Runtime, entitlements, notarize-when-env-present; `electron:mac`
- M365 client/tenant from Settings or `PIT_M365_*`, off by default, timeouts + clear errors
