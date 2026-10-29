import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

if (os.platform() === 'darwin') {
  const root = path.join(process.cwd(), 'node_modules', 'node-pty', 'prebuilds')
  if (fs.existsSync(root)) {
    for (const target of fs.readdirSync(root)) {
      const helper = path.join(root, target, 'spawn-helper')
      if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755)
    }
  }
}
