<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# Windows code signing (#64)

PIT Agent signs Windows installers through **electron-builder environment variables only**. Certificate files and passwords must never be committed.

## Environment variable names

| Name | Purpose |
|------|---------|
| `CSC_LINK` | Path to a `.pfx`, or base64 of the `.pfx` |
| `CSC_KEY_PASSWORD` | Password for that `.pfx` |
| `WIN_CSC_LINK` | Alias accepted by local scripts (mapped to `CSC_LINK` when `CSC_LINK` is empty) |
| `WIN_CSC_KEY_PASSWORD` | Alias mapped to `CSC_KEY_PASSWORD` when that is empty |

GitHub Actions may store the same material as repository secrets named `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`. Values stay in the secret store — not in the repo.

## Unsigned builds (default)

When the cert env vars are absent, packaging still succeeds and logs:

`Windows code signing: SKIPPED (CSC_LINK/WIN_CSC_LINK absent) — producing an UNSIGNED installer for local QA only.`

```powershell
Push-Location D:\PIT\pit-agent
npm.cmd run electron:build
# or
npm.cmd run release:package -- --platform windows
Pop-Location
```

## Signed build

Set the env vars in your shell (not in `.env` committed to git), then:

```powershell
$env:CSC_LINK = "D:\secure\your-code-signing.pfx"
$env:CSC_KEY_PASSWORD = "<password — never commit>"
npm.cmd run electron:win:signed
```

`electron:win:signed` fails fast if the cert env vars are missing.

Preflight (names only; does not upload or print secrets):

```powershell
npm.cmd run release:signing -- --platform Windows --require-signing
```

## Verify signature

After a signed build:

```powershell
npm.cmd run electron:win:verify
# or with an explicit artifact
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-windows-signature.ps1 "release\PIT Agent Setup <version>.exe"
```

The verify script prefers `signtool verify /pa` when the Windows SDK is installed, otherwise `Get-AuthenticodeSignature`.

## What Virender must provide

1. A valid Windows Authenticode code-signing certificate (`.pfx`) and its password.
2. Set `CSC_LINK` + `CSC_KEY_PASSWORD` (or the `WIN_CSC_*` aliases) on the build machine or as GitHub Actions secrets.
3. Run `npm.cmd run electron:win:signed`, then `npm.cmd run electron:win:verify`.
