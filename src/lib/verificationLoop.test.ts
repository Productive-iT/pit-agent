import { describe, expect, it } from 'vitest'
import { commandsFromPackageJson, runBoundedVerificationLoop } from './verificationLoop'

describe('verification loop', () => {
  it('selects only project-defined lint and test scripts', () => {
    expect(commandsFromPackageJson(JSON.stringify({ scripts: { lint: 'tsc', test: 'vitest', build: 'vite' } }))).toEqual(['npm run lint', 'npm run test'])
    expect(commandsFromPackageJson('{bad')).toEqual([])
  })

  it('repairs and retries until success, capped at three attempts', async () => {
    let runs = 0
    let repairs = 0
    const result = await runBoundedVerificationLoop(['npm run lint'], async () => {
      runs += 1
      return runs === 2 ? { ok: true, output: 'pass' } : { ok: false, output: 'first failure' }
    }, async () => { repairs += 1; return true })
    expect(result.ok).toBe(true)
    expect(result.attempts).toBe(2)
    expect(repairs).toBe(1)
  })

  it('stops after three failures and exposes the last failure', async () => {
    let runs = 0
    const result = await runBoundedVerificationLoop(['npm test'], async () => {
      runs += 1
      return { ok: false, output: `failure ${runs}` }
    }, async () => true)
    expect(result).toMatchObject({ ok: false, attempts: 3 })
    expect(runs).toBe(3)
    expect(result.checks[0].output).toBe('failure 3')
  })
})
