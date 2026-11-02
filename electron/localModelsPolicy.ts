export function localModelsDisabledError(enabled: boolean): string | undefined {
  return enabled ? undefined : 'Built-in local models are disabled. Enable them in Settings > Models > Local models.'
}

export function needsHeavyModelApproval(fit: string): boolean {
  return fit === 'too-heavy'
}

export function exceedsMemoryGuard(needBytes: number, totalRamBytes: number, swapBytes = 0): boolean {
  return needBytes > Math.max(0, totalRamBytes) + Math.max(0, swapBytes)
}
