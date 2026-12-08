import { describe, expect, it } from 'vitest'
import { kvCacheBytes } from './memory'

const QWEN3_8B = {
  layer_count: 36,
  head_count: 32,
  head_count_kv: 8,
  embedding_length: 4096,
  key_length: 128,
  value_length: 128,
}

describe('the size of the KV cache', () => {
  it('is a key and a value per token, layer and key/value head, at two bytes each', () => {
    // 144 KiB per token: 36 × 8 × (128 + 128) × 2
    expect(kvCacheBytes(QWEN3_8B, 1)).toBe(147_456)
    expect(kvCacheBytes(QWEN3_8B, 40_960)).toBe(147_456 * 40_960)
  })

  it('takes the head size from the embedding length when keys and values have none', () => {
    const llama = { ...QWEN3_8B, layer_count: 32, head_count_kv: 32, key_length: null, value_length: null }
    expect(kvCacheBytes(llama, 4096)).toBe(32 * 32 * 256 * 4096 * 2)
  })

  it('uses the sizes the model gives, even when they differ from the head size', () => {
    // Gemma 3 4B: 256-wide keys and values with an embedding of 2560 and 8 heads.
    const gemma = { layer_count: 34, head_count: 8, head_count_kv: 4, embedding_length: 2560, key_length: 256, value_length: 256 }
    expect(kvCacheBytes(gemma, 1)).toBe(34 * 4 * 512 * 2)
  })

  it.each([
    { layer_count: null },
    { head_count_kv: null },
    { key_length: null, head_count: null },
    { value_length: null, embedding_length: null },
  ])('is unknown without %o', (missing) => {
    expect(kvCacheBytes({ ...QWEN3_8B, ...missing }, 4096)).toBeNull()
  })

  it('is unknown without a context', () => {
    expect(kvCacheBytes(QWEN3_8B, 0)).toBeNull()
    expect(kvCacheBytes(QWEN3_8B, Number.NaN)).toBeNull()
  })
})
