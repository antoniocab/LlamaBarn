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
