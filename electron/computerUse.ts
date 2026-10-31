import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type ComputerActionName = 'computer_screenshot' | 'computer_click' | 'computer_type' | 'computer_key' | 'computer_scroll'
export type ComputerActionArgs = Record<string, unknown>

const BLOCKED = [
  'password manager', '1password', 'lastpass', 'bitwarden', 'keepass', 'lock screen', 'windows security',
  'user account control', 'uac', 'bank', 'banking', 'payment', 'checkout', 'credit card', 'debit card', 'paypal',
]
let emergencyStopped = false

export function isEmergencyStopped(): boolean { return emergencyStopped }
export function emergencyStop(): void { emergencyStopped = true }
export function clearEmergencyStop(): void { emergencyStopped = false }

export function computerUseEnabled(settings: Record<string, unknown>): boolean { return settings.computerUseEnabled === true }

export function blockReason(title = '', url = ''): string | undefined {
  const haystack = `${title} ${url}`.toLocaleLowerCase()
  const match = BLOCKED.find((term) => haystack.includes(term))
  return match ? `Blocked computer use on protected surface: ${match}.` : undefined
}

export function maskComputerText(text: string, fieldName = ''): string {
  if (/password|passcode|secret|token|api[-_ ]?key|credential/i.test(fieldName)) return '[redacted]'
  if (text.length > 40) return `${text.slice(0, 40)}…`
  return text
}

export function computerActionDetail(name: ComputerActionName, args: ComputerActionArgs): string {
  if (name === 'computer_click') return `Click at (${Number(args.x) || 0}, ${Number(args.y) || 0}).`
  if (name === 'computer_scroll') return `Scroll at (${Number(args.x) || 0}, ${Number(args.y) || 0}) by (${Number(args.deltaX) || 0}, ${Number(args.deltaY) || 0}).`
  if (name === 'computer_key') return `Press key: ${String(args.key || '')}.`
  if (name === 'computer_type') return `Type: ${maskComputerText(String(args.text || ''), String(args.fieldName || ''))}.`
  return 'Capture a screenshot of the desktop.'
}

export function escapeSendKeys(value: string): string {
  const replacements: Record<string, string> = { '+': '{+}', '^': '{^}', '%': '{%}', '~': '{~}', '(': '{(}', ')': '{)}', '[': '{[}', ']': '{]}', '{': '{{}', '}': '{}}' }
  return value.replace(/[+^%~()[\]{}]/g, (token) => replacements[token] || token)
}

export function sendKeysValue(name: 'computer_type' | 'computer_key', value: string): string {
  const payload = name === 'computer_type' ? escapeSendKeys(value) : value
  return payload.replace(/'/g, "''")
}

export function createRateLimiter(limit = 30, windowMs = 60_000) {
  const timestamps: number[] = []
  return {
    allow(now = Date.now()) {
      while (timestamps.length && timestamps[0] <= now - windowMs) timestamps.shift()
      if (timestamps.length >= limit) return false
      timestamps.push(now)
      return true
    },
    count(now = Date.now()) {
      while (timestamps.length && timestamps[0] <= now - windowMs) timestamps.shift()
      return timestamps.length
    },
  }
}

export async function executeComputerAction(name: ComputerActionName, args: ComputerActionArgs, outputPath?: string): Promise<{ success: boolean; error?: string; imagePath?: string; imageData?: string; testAction?: unknown }> {
  if (emergencyStopped) return { success: false, error: 'Computer use is stopped. Re-enable it in Settings > Computer use.' }
  if (process.env.VD_AGENT_COMPUTER_USE_TEST_MODE === '1') {
    if (name === 'computer_screenshot') return { success: true, imageData: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', testAction: { name, args } }
    return { success: true, testAction: { name, args } }
  }
  if (process.platform !== 'win32') return { success: false, error: `Computer use is not supported on ${process.platform} yet.` }
  const x = Number(args.x) || 0
  const y = Number(args.y) || 0
  const script = name === 'computer_screenshot'
    ? `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Windows.Forms;Add-Type -AssemblyName System.Drawing;$b=[System.Windows.Forms.SystemInformation]::VirtualScreen;$bmp=New-Object Drawing.Bitmap $b.Width,$b.Height;$g=[Drawing.Graphics]::FromImage($bmp);$g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size);$bmp.Save('${String(outputPath || '').replace(/'/g, "''")}',[Drawing.Imaging.ImageFormat]::Png);$g.Dispose();$bmp.Dispose()`
    : name === 'computer_click'
    ? `$u=Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int X,int Y);[DllImport("user32.dll")] public static extern void mouse_event(uint f,uint dx,uint dy,uint d,uint e);' -Name M -Namespace W -PassThru;[void]$u::SetCursorPos(${x},${y});$u::mouse_event(2,0,0,0,0);$u::mouse_event(4,0,0,0,0)`
    : name === 'computer_scroll'
      ? `$u=Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int X,int Y);[DllImport("user32.dll")] public static extern void mouse_event(uint f,uint dx,uint dy,uint d,uint e);' -Name M -Namespace W -PassThru;[void]$u::SetCursorPos(${x},${y});$u::mouse_event(2048,0,0,${Number(args.deltaY) || 0},0)`
      : name === 'computer_key'
        ? `$w=New-Object -ComObject WScript.Shell;$w.SendKeys('${sendKeysValue('computer_key', String(args.key || ''))}')`
        : name === 'computer_type'
          ? `$w=New-Object -ComObject WScript.Shell;$w.SendKeys('${sendKeysValue('computer_type', String(args.text || ''))}')`
          : ''
  if (!script) return { success: false, error: 'Unsupported computer action.' }
  try { await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 5_000 }); return name === 'computer_screenshot' ? { success: true, imagePath: outputPath } : { success: true } }
  catch (error: any) { return { success: false, error: error?.message || 'Computer action failed.' } }
}
