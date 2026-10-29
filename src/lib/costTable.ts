export type ModelPrice = { inputPerMillion: number; outputPerMillion: number }
export type PricingTable = Record<string, ModelPrice>

export const DEFAULT_PRICING_TABLE: PricingTable = {
  groq: { inputPerMillion: 0.05, outputPerMillion: 0.08 },
  cerebras: { inputPerMillion: 0.1, outputPerMillion: 0.1 },
  deepseek: { inputPerMillion: 0.14, outputPerMillion: 0.28 },
  gemini: { inputPerMillion: 0.075, outputPerMillion: 0.3 },
  mistral: { inputPerMillion: 0.25, outputPerMillion: 0.25 },
  together: { inputPerMillion: 0.1, outputPerMillion: 0.1 },
  fireworks: { inputPerMillion: 0.2, outputPerMillion: 0.2 },
  deepinfra: { inputPerMillion: 0.07, outputPerMillion: 0.07 },
  openai: { inputPerMillion: 2.5, outputPerMillion: 10 },
  anthropic: { inputPerMillion: 3, outputPerMillion: 15 },
}

export function normalizePricingTable(value: unknown): PricingTable {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const result: PricingTable = {}
  for (const [key, raw] of Object.entries(source).slice(0, 100)) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const input = Number(item.inputPerMillion)
    const output = Number(item.outputPerMillion)
    if (Number.isFinite(input) && input >= 0 && input <= 10_000 && Number.isFinite(output) && output >= 0 && output <= 10_000) {
      result[key.slice(0, 80)] = { inputPerMillion: input, outputPerMillion: output }
    }
  }
  return { ...DEFAULT_PRICING_TABLE, ...result }
}

export function priceFor(table: PricingTable, providerId: string, model?: string): ModelPrice {
  const normalized = normalizePricingTable(table)
  return normalized[`${providerId}:${model || ''}`] || normalized[providerId] || { inputPerMillion: 0, outputPerMillion: 0 }
}

export function estimateCost(table: PricingTable, providerId: string, model: string | undefined, inputTokens: number, outputTokens: number): number {
  const price = priceFor(table, providerId, model)
  return (Math.max(0, inputTokens) / 1_000_000) * price.inputPerMillion + (Math.max(0, outputTokens) / 1_000_000) * price.outputPerMillion
}
