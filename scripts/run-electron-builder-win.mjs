/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Windows electron-builder entry that signs only when CSC env vars are present.
 * Accepts CSC_LINK / CSC_KEY_PASSWORD, or WIN_CSC_LINK / WIN_CSC_KEY_PASSWORD aliases.
 * Unsigned builds stay allowed unless --require-signing is passed.
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { releaseSigningPlan } from './release-signing.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const builderCli = path.join(root, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')
const requireSigning = process.argv.includes('--require-signing')
const plan = releaseSigningPlan({ os: 'Windows', env: process.env })

if (requireSigning && !plan.signed) {
  console.error('Windows signed build requires CSC_LINK (or WIN_CSC_LINK) and CSC_KEY_PASSWORD (or WIN_CSC_KEY_PASSWORD).')
  console.error('Values must stay in the environment — never commit certificates or passwords.')
  process.exitCode = 1
} else if (plan.signed) {
  console.log('Windows code signing: ENABLED (certificate env vars present).')
  const child = spawn(process.execPath, [builderCli, '--win', '--publish', 'never', '--config.win.signAndEditExecutable=true'], {
    cwd: root,
    env: { ...process.env, ...plan.env },
    stdio: 'inherit',
    windowsHide: true,
  })
  child.once('exit', (code) => { process.exitCode = code ?? 1 })
} else {
  console.log('Windows code signing: SKIPPED (CSC_LINK/WIN_CSC_LINK absent) — producing an UNSIGNED installer for local QA only.')
  const child = spawn(process.execPath, [builderCli, '--win', '--publish', 'never', '--config.win.signAndEditExecutable=false'], {
    cwd: root,
    env: { ...process.env, ...plan.env },
    stdio: 'inherit',
    windowsHide: true,
  })
  child.once('exit', (code) => { process.exitCode = code ?? 1 })
}
