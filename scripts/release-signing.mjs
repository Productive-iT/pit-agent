/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Decide whether a release build should sign.
 * Missing signing secrets still produce installers.
 *
 *   node scripts/release-signing.mjs >> "$GITHUB_ENV"
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Map WIN_CSC_* aliases used in CI secrets onto electron-builder's CSC_* names. */
export function withWindowsCertAliases(env = {}) {
  const next = { ...env }
  if (!String(next.CSC_LINK || '').trim() && String(next.WIN_CSC_LINK || '').trim()) {
    next.CSC_LINK = next.WIN_CSC_LINK
  }
  if (!String(next.CSC_KEY_PASSWORD || '').trim() && String(next.WIN_CSC_KEY_PASSWORD || '').trim()) {
    next.CSC_KEY_PASSWORD = next.WIN_CSC_KEY_PASSWORD
  }
  return next
}

export function releaseSigningPlan({ os, env = {} }) {
  const resolved = os === 'Windows' ? withWindowsCertAliases(env) : { ...env }
  const link = String(resolved.CSC_LINK || '').trim()
  const password = String(resolved.CSC_KEY_PASSWORD || '').trim()
  const hasKeychainIdentity = os === 'macOS' && Boolean(String(resolved.CSC_NAME || '').trim())
  const hasCert = Boolean(link && password) || hasKeychainIdentity
  const notarize = Boolean(
    String(resolved.APPLE_ID || '').trim()
    && String(resolved.APPLE_APP_SPECIFIC_PASSWORD || '').trim()
    && String(resolved.APPLE_TEAM_ID || '').trim(),
  )

  if (os === 'Windows') {
    if (hasCert) {
      return {
        signed: true,
        builderArgs: '--win --config.win.signAndEditExecutable=true',
        env: {
          CSC_LINK: link,
          CSC_KEY_PASSWORD: password,
        },
      }
    }
    return {
      signed: false,
      builderArgs: '--win --config.win.signAndEditExecutable=false',
      env: { CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
    }
  }

  if (os === 'macOS') {
    const clearApple = {
      APPLE_ID: '',
      APPLE_APP_SPECIFIC_PASSWORD: '',
      APPLE_TEAM_ID: '',
    }
    if (hasCert) {
      return { signed: true, notarize, builderArgs: '--mac', env: notarize ? {} : clearApple }
    }
    return {
      signed: false,
      notarize: false,
      builderArgs: '--mac',
      env: { CSC_IDENTITY_AUTO_DISCOVERY: 'false', ...clearApple },
    }
  }

  return { signed: false, builderArgs: '--linux', env: {} }
}

const invoked = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (invoked === fileURLToPath(import.meta.url)) {
  const plan = releaseSigningPlan({ os: process.env.RUNNER_OS || '', env: process.env })
  const lines = [`BUILDER_ARGS=${plan.builderArgs}`]
  for (const [key, value] of Object.entries(plan.env)) lines.push(`${key}=${value}`)
  process.stdout.write(`${lines.join('\n')}\n`)
}
