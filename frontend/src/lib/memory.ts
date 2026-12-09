import type { ModelDetails } from './api'

type Attention = Pick<
  ModelDetails,
  'layer_count' | 'head_count' | 'head_count_kv' | 'embedding_length' | 'key_length' | 'value_length'
>

/** FP16, Ollama's default for the KV cache: two bytes per number. */
const FP16_BYTES = 2

/**
 * Memory an FP16 KV cache takes for `context` tokens: a key and a value for
 * every token, in every layer and key/value head. Without key and value sizes
 * in the metadata, both are the head size (embedding length / heads). Null when
 * the metadata doesn't say enough.
 */
export function kvCacheBytes(model: Attention, context: number): number | null {
  const layers = model.layer_count
  const kvHeads = model.head_count_kv
  const headSize = model.embedding_length && model.head_count ? model.embedding_length / model.head_count : null
  const keySize = model.key_length ?? headSize
  const valueSize = model.value_length ?? headSize
  if (!layers || !kvHeads || !keySize || !valueSize || !(context > 0)) return null
  return layers * kvHeads * (keySize + valueSize) * context * FP16_BYTES
}

/**
 * Bytes in a KB, MB, GB and TB as LlamaBarn counts them: binary, 1 GB = 1024³
 * bytes, like nvidia-smi and the VRAM and RAM a machine comes with. Sizes, the
 * memory in use and the memory set for a server all count this way, so they
 * compare exactly. (The Ollama CLI and Hugging Face count decimal GB, 10⁹ bytes.)
 */
export const KB = 1024
export const MB = 1024 * KB
export const GB = 1024 * MB
export const TB = 1024 * GB

/** From this share of a server's memory on, its use shows as nearly full. */
export const NEARLY_FULL = 0.9

/** How much of a server's VRAM or RAM is in use: `nearly` from 90 %, `over` past all of it. */
export type Fill = 'ok' | 'nearly' | 'over'

export function memoryFill(usedBytes: number, capacityGb: number): Fill {
  const capacity = capacityGb * GB
  if (usedBytes > capacity) return 'over'
  return usedBytes >= capacity * NEARLY_FULL ? 'nearly' : 'ok'
}

/** Where a model would go on a server, as `memoryFit` works it out. */
export type Fit = 'vram' | 'ram' | 'spill' | 'over'

/**
 * Where a model taking `bytes` would go on a server with this memory: `vram`,
 * all in its VRAM, or `ram`, in its RAM when only that is known; `spill`, past
 * the VRAM, so Ollama moves layers to RAM; `over`, past VRAM and RAM together.
 * Null when neither is known.
 */
export function memoryFit(bytes: number, vramGb: number | null, ramGb: number | null): Fit | null {
  const vram = vramGb === null ? null : vramGb * GB
  const ram = ramGb === null ? null : ramGb * GB
  if (ram !== null && bytes > (vram ?? 0) + ram) return 'over'
  if (vram !== null) return bytes <= vram ? 'vram' : 'spill'
  return ram === null ? null : 'ram'
}
