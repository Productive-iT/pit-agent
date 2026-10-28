import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const releaseGate = fs.readFileSync(path.join(root, 'scripts', 'release-gate.ps1'), 'utf8')
const runCheck = releaseGate.match(/function Run-Check\([\s\S]*?\r?\n}\r?\n/)?.[0] ?? ''

describe('release gate result reporting', () => {
  it('keeps command output out of the boolean result returned by Run-Check', () => {
    expect(runCheck).toMatch(/Tee-Object -FilePath \$log \| ForEach-Object \{ Write-Host \$_ \}/)
    expect(runCheck).toMatch(/return \[bool\]\$ok/)
  })
})
