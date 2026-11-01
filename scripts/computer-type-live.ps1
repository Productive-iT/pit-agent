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
  $process = Start-Process -FilePath 'notepad.exe' -ArgumentList @($path) -PassThru
  $windowProcess = $null
  for ($attempt = 0; $attempt -lt 30 -and -not $windowProcess; $attempt++) {
    Start-Sleep -Milliseconds 200
    $windowProcess = Get-Process -Name notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like (([System.IO.Path]::GetFileName($path)) + ' - Notepad') } | Select-Object -First 1
  }
  if (-not $windowProcess) { throw 'Could not find the fresh Notepad window.' }
  $process = $windowProcess
  $shell = New-Object -ComObject WScript.Shell
  if (-not $shell.AppActivate($process.MainWindowTitle)) { throw 'Could not activate the fresh Notepad process.' }
  Start-Sleep -Milliseconds 200
  $source = 'using System;using System.ComponentModel;using System.Runtime.InteropServices;public static class UnicodeInput{[StructLayout(LayoutKind.Sequential)]struct INPUT{public uint type;public U union;}[StructLayout(LayoutKind.Explicit)]struct U{[FieldOffset(0)]public MOUSEINPUT mi;[FieldOffset(0)]public KEYBDINPUT ki;[FieldOffset(0)]public HARDWAREINPUT hi;}[StructLayout(LayoutKind.Sequential)]struct MOUSEINPUT{public int dx;public int dy;public uint mouseData;public uint dwFlags;public uint time;public UIntPtr dwExtraInfo;}[StructLayout(LayoutKind.Sequential)]struct KEYBDINPUT{public ushort wVk;public ushort wScan;public uint dwFlags;public uint time;public UIntPtr dwExtraInfo;}[StructLayout(LayoutKind.Sequential)]struct HARDWAREINPUT{public uint uMsg;public ushort wParamL;public ushort wParamH;}[DllImport("user32.dll",SetLastError=true)]static extern uint SendInput(uint n,INPUT[] inputs,int size);public static void Send(string text){var size=Marshal.SizeOf(typeof(INPUT));var expected=IntPtr.Size==8?40:28;if(size!=expected)throw new InvalidOperationException("Unexpected INPUT size: "+size);for(int i=0;i<text.Length;i++){var code=(ushort)text[i];var down=new INPUT();down.type=1;down.union.ki.wScan=code;down.union.ki.dwFlags=4;var sent=SendInput(1,new INPUT[]{down},size);if(sent!=1)throw new Win32Exception(Marshal.GetLastWin32Error());var up=new INPUT();up.type=1;up.union.ki.wScan=0;up.union.ki.dwFlags=6;sent=SendInput(1,new INPUT[]{up},size);if(sent!=1)throw new Win32Exception(Marshal.GetLastWin32Error());System.Threading.Thread.Sleep(3);}}}'
  Add-Type -TypeDefinition $source
  [UnicodeInput]::Send($text)
  Start-Sleep -Milliseconds 300
  $shell.SendKeys('^s')
  Start-Sleep -Milliseconds 600
  $actual = [System.IO.File]::ReadAllText($path)
  if ($actual -cne $text) { throw "Live check mismatch. Expected length $($text.Length), got length $($actual.Length)." }
  Write-Output "PASS: fresh Notepad file '$path' contains the expected Unicode text."
}
finally {
  if ($process -and -not $process.HasExited) { $process.CloseMainWindow() | Out-Null; Start-Sleep -Milliseconds 200; if (-not $process.HasExited) { $process.Kill() } }
  Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
}
