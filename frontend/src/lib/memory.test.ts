import { describe, expect, it } from 'vitest'
import { GB, kvCacheBytes, memoryFill, memoryFit } from './memory'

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

describe('the GB LlamaBarn counts in', () => {
  it('are binary, like the VRAM and RAM a machine comes with', () => {
    expect(GB).toBe(1024 ** 3)
  })
})

describe('memory in use, against what a server has', () => {
  it('is nearly full from 90 % on, and over past all of it', () => {
    expect(memoryFill(21.5 * GB, 24)).toBe('ok')
    expect(memoryFill(21.7 * GB, 24)).toBe('nearly')
    expect(memoryFill(24 * GB, 24)).toBe('nearly')
    expect(memoryFill(24.1 * GB, 24)).toBe('over')
  })

  it('is over only when the GB shown, to one decimal, are more than the server’s', () => {
    // Shown as 24.0 / 24 GB and 8.0 / 8 GB: full, not past it.
    expect(memoryFill(24 * GB + 1, 24)).toBe('nearly')
    expect(memoryFill(8.04 * GB, 8)).toBe('nearly')
    // Shown as 8.1 / 8 GB.
    expect(memoryFill(8.06 * GB, 8)).toBe('over')
    expect(memoryFill(7.5 * GB, 7.4)).toBe('over')
  })

  it('counts nothing in use when the amount comes out below zero', () => {
    expect(memoryFill(-2 * GB, 8)).toBe('ok')
  })

  it('takes the server’s GB as binary: a 24 GB GPU 95 % full is nearly full, not over', () => {
    // 24.5 GB to the Ollama CLI, which counts 10⁹ bytes to the GB.
    expect(memoryFill(Math.round(0.95 * 24 * GB), 24)).toBe('nearly')
    expect(memoryFill(25_000_000_000, 24)).toBe('nearly')
  })
})

describe('where a model fits on a server', () => {
  it('is nowhere to say without the server’s memory', () => {
    expect(memoryFit(10 * GB, null, null)).toBeNull()
  })

  it('in its VRAM, when it takes no more', () => {
    expect(memoryFit(12 * GB, 12, null)).toBe('vram')
    expect(memoryFit(12 * GB, 12, 32)).toBe('vram')
    // 25 GB in decimal units still fits a 24 GB card.
    expect(memoryFit(25_000_000_000, 24, null)).toBe('vram')
  })

  it('past the VRAM, with layers in RAM, when VRAM and RAM together hold it or RAM isn’t known', () => {
    expect(memoryFit(12.1 * GB, 12, null)).toBe('spill')
    expect(memoryFit(40 * GB, 8, 32)).toBe('spill')
    expect(memoryFit(200 * GB, 8, null)).toBe('spill')
  })

  it('over all of it, past VRAM and RAM together', () => {
    expect(memoryFit(40.1 * GB, 8, 32)).toBe('over')
    expect(memoryFit(9 * GB, null, 8)).toBe('over')
  })

  it('in its RAM, when only RAM is known', () => {
    expect(memoryFit(8 * GB, null, 8)).toBe('ram')
  })

  describe('with no layers on the GPU (num_gpu 0)', () => {
    it('in its RAM, whatever VRAM the server has', () => {
      expect(memoryFit(12 * GB, 24, 32, true)).toBe('ram')
      expect(memoryFit(32 * GB, null, 32, true)).toBe('ram')
    })

    it('over, past the RAM, though VRAM and RAM together would hold it', () => {
      expect(memoryFit(40 * GB, 24, 32, true)).toBe('over')
      expect(memoryFit(32 * GB + 1, null, 32, true)).toBe('over')
    })

    it('nowhere to say without the server’s RAM, never in VRAM or spilling', () => {
      expect(memoryFit(12 * GB, 24, null, true)).toBeNull()
      expect(memoryFit(40 * GB, 24, null, true)).toBeNull()
    })
  })
})
