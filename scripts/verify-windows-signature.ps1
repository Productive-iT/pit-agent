# ============================================================
# PIT Agent - Verify Windows Authenticode signature
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-windows-signature.ps1 [path\to\installer.exe]
# Env var NAMES only in docs; this script never prints certificate secrets.
# ============================================================
# @author Virender Dhiman
# @year 2026
# @project PIT Agent
# @license Proprietary. See LICENSE.

param(
  [Parameter(Position = 0)]
  [string]$Path
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

if (-not $Path) {
  $candidates = @()
  foreach ($dir in @((Join-Path $root 'release'), (Join-Path $root '.work'))) {
    if (Test-Path -LiteralPath $dir) {
      $candidates += Get-ChildItem -LiteralPath $dir -Recurse -File -Filter '*.exe' -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match 'Setup|PIT Agent' }
    }
  }
  if (-not $candidates) {
    Write-Error 'No Windows installer .exe found under release/ or .work/. Pass an explicit path.'
  }
  $Path = ($candidates | Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
}

$resolved = [System.IO.Path]::GetFullPath($Path)
if (-not (Test-Path -LiteralPath $resolved)) {
  Write-Error "File not found: $resolved"
}

Write-Output "Verifying: $resolved"

$signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
if ($signtool) {
  & $signtool.Source verify /pa $resolved
  if ($LASTEXITCODE -eq 0) {
    Write-Output 'signtool: SIGNED'
    exit 0
  }
  Write-Output 'signtool: UNSIGNED or INVALID'
  exit 1
}

$auth = Get-AuthenticodeSignature -FilePath $resolved
Write-Output ("Get-AuthenticodeSignature: Status={0} Signer={1}" -f $auth.Status, $(if ($auth.SignerCertificate) { $auth.SignerCertificate.Subject } else { '(none)' }))
if ($auth.Status -eq 'Valid') {
  Write-Output 'Authenticode: SIGNED'
  exit 0
}

Write-Output 'Authenticode: UNSIGNED or INVALID'
exit 1
