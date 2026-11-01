export type LocalModelFit = 'recommended' | 'possible' | 'too-heavy'

export interface LocalHardware {
  totalRamBytes: number
  freeRamBytes: number
  cpuCores: number
  freeDiskBytes: number
  gpuVramBytes?: number
}

export interface LocalModelRecord {
  id: string
  name: string
  filePath: string
  sizeBytes: number
  quant?: string
  contextLength?: number
  source: 'file' | 'huggingface'
  sha256?: string
  loaded?: boolean
}

export interface LocalModelRecommendation extends LocalModelRecord {
  estimatedNeedBytes: number
  fit: LocalModelFit
}

export const CURATED_LOCAL_MODELS = [
  { name: 'Qwen2.5 0.5B Instruct Q4', repo: 'Qwen/Qwen2.5-0.5B-Instruct-GGUF', file: 'qwen2.5-0.5b-instruct-q4_k_m.gguf', sizeBytes: 480_000_000 },
  { name: 'Qwen2.5 1.5B Instruct Q4', repo: 'Qwen/Qwen2.5-1.5B-Instruct-GGUF', file: 'qwen2.5-1.5b-instruct-q4_k_m.gguf', sizeBytes: 1_100_000_000 },
  { name: 'Llama 3.2 1B Instruct Q4', repo: 'bartowski/Llama-3.2-1B-Instruct-GGUF', file: 'Llama-3.2-1B-Instruct-Q4_K_M.gguf', sizeBytes: 800_000_000 },
  { name: 'Llama 3.2 3B Instruct Q4', repo: 'bartowski/Llama-3.2-3B-Instruct-GGUF', file: 'Llama-3.2-3B-Instruct-Q4_K_M.gguf', sizeBytes: 2_000_000_000 },
]

export function isGguf(buffer: Uint8Array): boolean {
  return buffer.length >= 4 && buffer[0] === 0x47 && buffer[1] === 0x47 && buffer[2] === 0x55 && buffer[3] === 0x46
}

export function estimateMemoryNeed(sizeBytes: number, contextSize: number, overhead = 0.15): number {
  const kvCache = Math.max(64 * 1024 * 1024, contextSize * 4096)
  return Math.ceil((sizeBytes + kvCache) * (1 + overhead))
}

export function fitBadge(needBytes: number, hardware: Pick<LocalHardware, 'freeRamBytes' | 'totalRamBytes'>): LocalModelFit {
  const available = Math.max(1, hardware.freeRamBytes)
  if (needBytes > hardware.totalRamBytes) return 'too-heavy'
  const ratio = needBytes / available
  return ratio <= 0.5 ? 'recommended' : ratio <= 0.8 ? 'possible' : 'too-heavy'
}

export function recommendModels(hardware: LocalHardware, contextSize = 4096): LocalModelRecommendation[] {
  return CURATED_LOCAL_MODELS.map((model, index) => ({
    id: `curated-${index}`,
    name: model.name,
    filePath: '',
    sizeBytes: model.sizeBytes,
    contextLength: contextSize,
    source: 'huggingface' as const,
    estimatedNeedBytes: estimateMemoryNeed(model.sizeBytes, contextSize),
    fit: fitBadge(estimateMemoryNeed(model.sizeBytes, contextSize), hardware),
  })).filter((model) => model.fit !== 'too-heavy').slice(0, 5)
}

export function isAllowedHuggingFaceUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && (url.hostname === 'huggingface.co' || url.hostname.endsWith('.huggingface.co'))
  } catch { return false }
}
