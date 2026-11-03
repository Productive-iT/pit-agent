export type EmbeddingRuntime = {
  modelId: string
  embed: (text: string) => Promise<number[]>
  dispose?: () => Promise<void> | void
}

export function prefixedEmbedding(slot: SemanticEmbeddingSlot, prefixes?: { document: string; query: string }) {
  return {
    document: (text: string) => slot.embed(`${prefixes?.document || ''}${text}`),
    query: (text: string) => slot.embed(`${prefixes?.query || ''}${text}`),
  }
}

/** Independent embedding slot; chat model lifecycle must not own this state. */
export class SemanticEmbeddingSlot {
  private runtime: EmbeddingRuntime | null = null

  get modelId(): string | undefined { return this.runtime?.modelId }
  get loaded(): boolean { return this.runtime !== null }

  async load(next: EmbeddingRuntime): Promise<void> {
    if (this.runtime?.modelId === next.modelId) return
    await this.unload()
    this.runtime = next
  }

  async unload(): Promise<void> {
    const current = this.runtime
    this.runtime = null
    await current?.dispose?.()
  }

  async embed(text: string): Promise<number[] | null> {
    if (!this.runtime) return null
    return this.runtime.embed(text)
  }
}
