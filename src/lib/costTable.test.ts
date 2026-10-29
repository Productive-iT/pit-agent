import { describe, expect, it } from 'vitest'
import { estimateCost, normalizePricingTable, priceFor } from './costTable'

describe('local pricing table', () => {
  it('keeps safe defaults and accepts bounded editable prices', () => {
    const table = normalizePricingTable({ fixture: { inputPerMillion: 1, outputPerMillion: 2 }, bad: { inputPerMillion: -1, outputPerMillion: 2 } })
    expect(priceFor(table, 'fixture')).toEqual({ inputPerMillion: 1, outputPerMillion: 2 })
    expect(priceFor(table, 'bad')).not.toEqual({ inputPerMillion: -1, outputPerMillion: 2 })
  })

  it('labels the result as an estimate through deterministic local arithmetic', () => {
    expect(estimateCost({ fixture: { inputPerMillion: 1, outputPerMillion: 2 } }, 'fixture', 'model', 1_000_000, 500_000)).toBe(2)
  })
})
