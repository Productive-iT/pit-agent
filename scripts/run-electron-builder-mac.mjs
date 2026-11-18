/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * macOS electron-builder entry. Refuses to run on non-darwin hosts.
 * Signing uses CSC_LINK/CSC_KEY_PASSWORD or CSC_NAME; notarization uses
 * APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID and is skipped when absent.
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { releaseSigningPlan } from './release-signing.mjs'

if (process.platform !== 'darwin') {
  console.error('electron:mac must run on macOS. This host cannot produce DMG/ZIP or notarize.')
  console.error('See docs/macos-build.md for Intel + Apple Silicon steps.')
  process.exitCode = 1
} else {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const builderCli = path.join(root, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')
  const plan = releaseSigningPlan({ os: 'macOS', env: process.env })

  if (plan.signed) {
    console.log(`macOS code signing: ENABLED${plan.notarize ? ' (notarization credentials present)' : ' (notarization SKIPPED — APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID absent)'}`)
  } else {
    console.log('macOS code signing: SKIPPED (CSC_LINK/CSC_NAME absent) — producing an UNSIGNED build for local QA only.')
  }

  const child = spawn(process.execPath, [builderCli, '--mac', '--publish', 'never'], {
    cwd: root,
    env: { ...process.env, ...plan.env },
    stdio: 'inherit',
  })
  child.once('exit', (code) => { process.exitCode = code ?? 1 })
}
