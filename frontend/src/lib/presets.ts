export type ParamKey = 'num_ctx' | 'temperature' | 'top_p' | 'top_k' | 'repeat_penalty' | 'num_gpu'

export type ParamValues = Partial<Record<ParamKey, number>>

export interface Preset {
  id: string
  label: string
  description: string
  values: ParamValues
}

export const PRESETS: Preset[] = [
  {
    id: 'coding',
    label: 'Coding',
    description: '32K context, low temperature',
    values: { num_ctx: 32768, temperature: 0.2, top_p: 0.9 },
  },
  {
    id: 'reasoning',
    label: 'Reasoning',
    description: '32K context, room to explore',
    values: { num_ctx: 32768, temperature: 0.6, top_p: 0.95 },
  },
  {
    id: 'compact',
    label: 'Compact / Fast',
    description: '8K context, less memory',
    values: { num_ctx: 8192, temperature: 0.7, top_p: 0.9 },
  },
]

export const CONTEXT_STEPS = [4096, 8192, 16384, 32768, 65536, 131072]

export interface SliderSpec {
  key: Exclude<ParamKey, 'num_ctx' | 'num_gpu'>
  label: string
  hint: string
  min: number
  max: number
  step: number
  /** Accepted by the number field, which can go past the slider's range. */
  inputMax: number
  /** Ollama's value when the model does not set one. */
  fallback: number
  integer?: boolean
}

export const SLIDERS: SliderSpec[] = [
  {
    key: 'temperature',
    label: 'Temperature',
    hint: 'Lower is more predictable, higher more varied.',
    min: 0,
    max: 2,
    step: 0.05,
    inputMax: 5,
    fallback: 0.8,
  },
  {
    key: 'top_p',
    label: 'Top P',
    hint: 'Samples from the smallest set of tokens whose probabilities add up to this.',
    min: 0,
    max: 1,
    step: 0.01,
    inputMax: 1,
    fallback: 0.9,
  },
  {
    key: 'top_k',
    label: 'Top K',
    hint: 'Samples from this many of the most likely tokens.',
    min: 0,
    max: 100,
    step: 1,
    inputMax: 100000,
    fallback: 40,
    integer: true,
  },
  {
    key: 'repeat_penalty',
    label: 'Repeat penalty',
    hint: 'Above 1 discourages repeating recent tokens.',
    min: 0.5,
    max: 2,
    step: 0.01,
    inputMax: 5,
    fallback: 1.1,
  },
]

export function matchesPreset(values: ParamValues, preset: Preset): boolean {
  return (Object.entries(preset.values) as [ParamKey, number][]).every(([key, value]) => values[key] === value)
}
