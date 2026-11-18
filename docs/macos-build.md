<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# macOS packaging and notarization (#65)

Build **only on a Mac**. `npm run electron:mac` refuses non-darwin hosts.

## Targets

electron-builder produces **separate `dmg` + `zip` for `x64` and `arm64`** (not a universal binary).

Why separate arches: #65 requires Intel and Apple Silicon QA; distinct artifacts make Gatekeeper and runtime checks unambiguous per CPU, avoid universal double-size payloads during iteration, and match how most electron-builder CI matrices ship.

## Hardened Runtime and entitlements

`package.json` sets `mac.hardenedRuntime: true` and points at `build/entitlements.mac.plist`:

| Entitlement | Why |
|-------------|-----|
| `com.apple.security.cs.allow-jit` | Required for Electron/V8 JIT under Hardened Runtime (needed for notarization). |
| `com.apple.security.cs.disable-library-validation` | Allows loading packaged native helpers (`node-pty`, `node-llama-cpp`) that ship with the app. |

Do **not** add `com.apple.security.cs.allow-unsigned-executable-memory` (legacy Electron only).

## Environment variable names

Signing:

| Name | Purpose |
|------|---------|
| `CSC_LINK` | Path or base64 of a Developer ID Application `.p12` |
| `CSC_KEY_PASSWORD` | Password for that `.p12` |
| `CSC_NAME` | Optional keychain identity name instead of `CSC_LINK` |

Notarization (all three required together; skipped cleanly when any are absent):

| Name | Purpose |
|------|---------|
| `APPLE_ID` | Apple ID email |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password (not the Apple ID password) |
| `APPLE_TEAM_ID` | Team ID |

`forceCodeSigning` stays `false`, so missing credentials produce an unsigned local build with a clear log line instead of failing the package step. electron-builder notarizes only when the Apple env vars are present (default behaviour).

## Build steps (on macOS)

```bash
cd /path/to/pit-agent
npm install
npm run typecheck
npm test
npm run electron:mac
# or: bash Mac/build.sh
```

With signing + notarization:

```bash
export CSC_LINK="$HOME/secure/developer-id.p12"
export CSC_KEY_PASSWORD="<password — never commit>"
export APPLE_ID="<apple id email>"
export APPLE_APP_SPECIFIC_PASSWORD="<app-specific password>"
export APPLE_TEAM_ID="<team id>"
npm run release:signing -- --platform macOS --require-official
npm run electron:mac
```

Artifacts land under `release/` (or the configured output), named per arch, e.g. `PIT Agent-<version>-arm64.dmg` and `PIT Agent-<version>-x64.dmg` (exact names follow electron-builder).

## Gatekeeper check

After a notarized build, on a clean Mac:

```bash
spctl -a -vv "/path/to/PIT Agent.app"
# or for a DMG-mounted app path
spctl -a -vv -t install "/path/to/PIT Agent-<version>-arm64.dmg"
```

Expect `accepted` / Developer ID + notarized. Right-click → Open remains a fallback only for unsigned local QA builds.

## Intel + Apple Silicon QA

On each architecture (or Rosetta where applicable):

1. Install from the matching `dmg`, launch from Applications.
2. Open a workspace, run a short chat, open the terminal, confirm the VS Code bridge install path.
3. Quit, uninstall/drag to Trash, confirm no leftover hang on relaunch.

## Terminal sandbox (`sandbox-exec`) — NOT CHECKED until a Mac run

On macOS, after packaging QA:

```bash
# From a checkout on the Mac (see docs/sandbox.md)
node scripts/sandbox-verify-mac.mjs
# or the platform verify entry once wired — still NOT CHECKED on Windows CI
```

Record pass/fail on #65. Do not mark 1.4.0 done until this live check passes.

## What Virender must provide

1. Apple Developer Program membership and a Developer ID Application certificate (`.p12` + password, or keychain identity).
2. App-specific password and Team ID for notarization.
3. Set the env var **names** above on the Mac build machine (or GitHub secrets `MAC_CSC_*` / `APPLE_*`).
4. Run `npm run electron:mac`, Gatekeeper `spctl`, Intel + Apple Silicon QA, and the `sandbox-exec` verify script.
