param([switch]$Run)

if (-not $Run) {
  Write-Output 'NOT RUN: pass -Run to opt into the Notepad live check.'
  return
}

$ErrorActionPreference = 'Stop'
$text = 'a+b (test) ~%^{}[] ' + [string]([char]0x0928) + [string]([char]0x092E) + [string]([char]0x0938) + [string]([char]0x094D) + [string]([char]0x0924) + [string]([char]0x0947)
$path = Join-Path ([System.IO.Path]::GetTempPath()) ("vd-agent-computer-type-{0}.txt" -f ([guid]::NewGuid().ToString('N')))
[System.IO.File]::WriteAllText($path, '')
$process = $null
try {
  $tempTitle = ([System.IO.Path]::GetFileName($path)) + ' - Notepad'
  if (Get-Process -Name notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -eq $tempTitle }) { throw 'A Notepad window for this live-check temp file is already open.' }
  $process = Start-Process -FilePath 'notepad.exe' -ArgumentList @($path) -PassThru
  $windowProcess = $null
  for ($attempt = 0; $attempt -lt 30 -and -not $windowProcess; $attempt++) {
    Start-Sleep -Milliseconds 200
    $windowProcess = Get-Process -Name notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like (([System.IO.Path]::GetFileName($path)) + ' - Notepad') } | Select-Object -First 1
  }
  if (-not $windowProcess) { throw 'Could not find the fresh Notepad window.' }
  $process = $windowProcess
  $shell = New-Object -ComObject WScript.Shell
  for ($focus = 0; $focus -lt 3; $focus++) {
    if (-not $shell.AppActivate($process.MainWindowTitle)) { throw 'Could not activate the fresh Notepad process.' }
    Start-Sleep -Milliseconds 300
  }
  $source = 'using System;using System.ComponentModel;using System.Runtime.InteropServices;public static class UnicodeInput{[StructLayout(LayoutKind.Sequential,Pack=8)]struct INPUT{public uint type;public U union;}[StructLayout(LayoutKind.Explicit,Size=32)]struct U{[FieldOffset(0)]public MOUSEINPUT mi;[FieldOffset(0)]public KEYBDINPUT ki;[FieldOffset(0)]public HARDWAREINPUT hi;}[StructLayout(LayoutKind.Sequential,Pack=8)]struct MOUSEINPUT{public int dx;public int dy;public uint mouseData;public uint dwFlags;public uint time;public UIntPtr dwExtraInfo;}[StructLayout(LayoutKind.Sequential,Pack=8)]struct KEYBDINPUT{public ushort wVk;public ushort wScan;public uint dwFlags;public uint time;public UIntPtr dwExtraInfo;}[StructLayout(LayoutKind.Sequential,Pack=8)]struct HARDWAREINPUT{public uint uMsg;public ushort wParamL;public ushort wParamH;}[DllImport("user32.dll",SetLastError=true)]static extern uint SendInput(uint n,INPUT[] inputs,int size);public static void Send(string text){var size=Marshal.SizeOf(typeof(INPUT));var expected=IntPtr.Size==8?40:28;if(size!=expected)throw new InvalidOperationException("Unexpected INPUT size: "+size);for(int i=0;i<text.Length;i++){var code=(ushort)text[i];var down=new INPUT();down.type=1;down.union.ki.wScan=code;down.union.ki.dwFlags=4;var up=new INPUT();up.type=1;up.union.ki.wScan=code;up.union.ki.dwFlags=6;var sent=SendInput(2,new INPUT[]{down,up},size);if(sent!=2)throw new Win32Exception(Marshal.GetLastWin32Error());System.Threading.Thread.Sleep(20);}}}'
  Add-Type -TypeDefinition $source
  $matched = $false
  for ($attempt = 1; $attempt -le 5 -and -not $matched; $attempt++) {
    if ($attempt -gt 1) { $shell.SendKeys('^a'); Start-Sleep -Milliseconds 100; $shell.SendKeys('{BACKSPACE}'); Start-Sleep -Milliseconds 100 }
    [UnicodeInput]::Send($text)
    Start-Sleep -Milliseconds 300
    $shell.SendKeys('^s')
    Start-Sleep -Milliseconds 600
    $actual = [System.IO.File]::ReadAllText($path)
    $matched = $actual -ceq $text
  }
  if (-not $matched) { throw "Live check mismatch after 5 attempts. Expected length $($text.Length), got length $($actual.Length)." }
  Write-Output "PASS: fresh Notepad file '$path' contains the expected Unicode text."
}
finally {
  if ($process) {
    try { $owned = Get-Process -Id $process.Id -ErrorAction Stop; if (-not $owned.HasExited) { $owned.CloseMainWindow() | Out-Null; Start-Sleep -Milliseconds 200; if (-not $owned.HasExited) { $owned.Kill() } } } catch { }
  }
  Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
}
