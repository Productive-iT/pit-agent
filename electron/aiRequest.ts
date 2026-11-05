import { classifyModelError, type ModelErrorKind } from '../src/lib/modelSelect'

export const DEFAULT_AI_REQUEST_TIMEOUT_MS = 120_000
export type ProviderHttpError = { error: string; kind: ModelErrorKind; status?: number }

export async function withAiRequestTimeout<T>(operation: (signal: AbortSignal) => Promise<T>, timeoutMs = DEFAULT_AI_REQUEST_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error(`Model response timed out after ${Math.ceil(timeoutMs / 1000)}s. Retry or switch models.`)) }, timeoutMs)
  })
  try {
    return await Promise.race([operation(controller.signal), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function providerHttpError(status: number, body: string, redact = (value: string) => value): ProviderHttpError {
  const error = `API error (${status}): ${redact(body).slice(0, 300)}`
  return { error, status, kind: classifyModelError(error, status) }
}
