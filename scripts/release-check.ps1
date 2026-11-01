param(
  [string]$ReleaseDirectory = (Join-Path $PSScriptRoot '..\release')
)

$ErrorActionPreference = 'Stop'
$resolved = [System.IO.Path]::GetFullPath($ReleaseDirectory)
Write-Output "Release directory: $resolved"
if (-not (Test-Path -LiteralPath $resolved)) {
  Write-Output 'Installer presence: NONE (release directory missing)'
  Write-Output 'Signing: UNSIGNED'
  Write-Output 'AppImage ELF check: NOT CHECKED (no artifact)'
  return
}

$artifacts = Get-ChildItem -LiteralPath $resolved -File | Where-Object { $_.Extension -in '.exe', '.dmg', '.zip', '.AppImage', '.deb', '.rpm' }
if (-not $artifacts) {
  Write-Output 'Installer presence: NONE'
} else {
  foreach ($artifact in $artifacts) {
    $hash = (Get-FileHash -LiteralPath $artifact.FullName -Algorithm SHA256).Hash
    Write-Output ("Installer: {0} | bytes={1} | sha256={2}" -f $artifact.Name, $artifact.Length, $hash)
  }
}

$signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
$windowsInstallers = $artifacts | Where-Object { $_.Extension -eq '.exe' }
if ($signtool -and $windowsInstallers) {
  foreach ($artifact in $windowsInstallers) {
    & $signtool.Source verify /pa $artifact.FullName *> $null
    Write-Output ("Signing: {0} | {1}" -f $artifact.Name, $(if ($LASTEXITCODE -eq 0) { 'SIGNED' } else { 'SIGNATURE_INVALID' }))
  }
} else {
  Write-Output 'Signing: UNSIGNED (signtool or Windows installer not present)'
}

foreach ($appImage in ($artifacts | Where-Object { $_.Extension -eq '.AppImage' })) {
  $bytes = [System.IO.File]::ReadAllBytes($appImage.FullName)
  $elf = $bytes.Length -ge 4 -and $bytes[0] -eq 0x7f -and $bytes[1] -eq 0x45 -and $bytes[2] -eq 0x4c -and $bytes[3] -eq 0x46
  Write-Output ("AppImage ELF check: {0} | {1}" -f $appImage.Name, $(if ($elf) { 'PASS' } else { 'FAIL' }))
}
