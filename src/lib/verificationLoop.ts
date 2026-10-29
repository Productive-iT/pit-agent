export const MAX_AUTO_VERIFY_ATTEMPTS = 3

export type VerificationCheck = { command: string; ok: boolean; output: string }
export type VerificationFailure = { attempt: number; checks: VerificationCheck[] }

export function commandsFromPackageJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as { scripts?: Record<string, unknown> }
    const scripts = parsed.scripts || {}
    return ['lint', 'test'].filter((name) => typeof scripts[name] === 'string').map((name) => `npm run ${name}`)
  } catch {
    return []
  }
}

/** Run project verification with a hard cap; the repair callback decides whether to retry. */
export async function runBoundedVerificationLoop(
  commands: string[],
  run: (command: string) => Promise<{ ok: boolean; output: string }>,
  repair: (failure: VerificationFailure) => Promise<boolean>,
  maxAttempts = MAX_AUTO_VERIFY_ATTEMPTS,
): Promise<{ ok: boolean; attempts: number; checks: VerificationCheck[] }> {
  const cap = Math.max(1, Math.min(MAX_AUTO_VERIFY_ATTEMPTS, Math.floor(maxAttempts)))
  let lastChecks: VerificationCheck[] = []
  for (let attempt = 1; attempt <= cap; attempt += 1) {
    const checks: VerificationCheck[] = []
    for (const command of commands) {
      const result = await run(command)
      checks.push({ command, ...result })
      if (!result.ok) break
    }
    lastChecks = checks
    if (checks.length === commands.length && checks.every((check) => check.ok)) return { ok: true, attempts: attempt, checks }
    if (attempt === cap || !await repair({ attempt, checks })) return { ok: false, attempts: attempt, checks }
  }
  return { ok: false, attempts: cap, checks: lastChecks }
}
