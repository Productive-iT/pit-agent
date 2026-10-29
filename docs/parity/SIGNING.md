# Release signing hooks

Signing remains disabled by default for local and QA builds. The repository is
ready for an operator to provide credentials at release time without putting a
certificate, password, or Apple account value in source control.

Windows electron-builder hooks use `CSC_LINK` (a path or secret reference to a
PFX) and `CSC_KEY_PASSWORD`. Set `CSC_IDENTITY_AUTO_DISCOVERY=false` when the
release job must not inspect a machine certificate store. The package config
keeps `forceCodeSigning: false` and `win.signExecutable: false` unless the
release operator explicitly enables signing in the release environment.

macOS signing uses `CSC_LINK` and `CSC_KEY_PASSWORD` (or a pre-installed
identity selected with `CSC_NAME`). Notarization additionally requires
`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`.

The existing `npm run release:signing` preflight checks these variables without
printing their values. Use `--require-signing` or `--require-official` only in a
release job that has supplied the credentials. No certificate or account is
required for the unsigned local build.
