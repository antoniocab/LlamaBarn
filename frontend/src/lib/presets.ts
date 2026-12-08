// The settings the tuner edits. Their names, help and "Learn more" texts are
// in the translations, under param.<key>, help.<key> and learn.<key>.

export type ParamKey = 'num_ctx' | 'temperature' | 'top_p' | 'top_k' | 'min_p' | 'repeat_penalty' | 'num_gpu'

export type ParamValues = Partial<Record<ParamKey, number>>

/** The order of the settings in the tuner, which also saves them. */
export const EDITED: ParamKey[] = ['num_ctx', 'temperature', 'top_p', 'top_k', 'min_p', 'repeat_penalty', 'num_gpu']

export interface Preset {
  /** Its name and description are preset.<id>.label and preset.<id>.description. */
  id: 'coding' | 'reasoning' | 'compact'
  values: ParamValues
}

export const PRESETS: Preset[] = [
  { id: 'coding', values: { num_ctx: 32768, temperature: 0.2, top_p: 0.9 } },
  { id: 'reasoning', values: { num_ctx: 32768, temperature: 0.6, top_p: 0.95 } },
  { id: 'compact', values: { num_ctx: 8192, temperature: 0.7, top_p: 0.9 } },
]

export const CONTEXT_STEPS = [4096, 8192, 16384, 32768, 65536, 131072]

export type SliderKey = Exclude<ParamKey, 'num_ctx' | 'num_gpu'>

export interface SliderSpec {
  key: SliderKey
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
  { key: 'temperature', min: 0, max: 2, step: 0.05, inputMax: 5, fallback: 0.8 },
  { key: 'top_p', min: 0, max: 1, step: 0.01, inputMax: 1, fallback: 0.9 },
  { key: 'top_k', min: 0, max: 100, step: 1, inputMax: 100000, fallback: 40, integer: true },
  { key: 'min_p', min: 0, max: 1, step: 0.01, inputMax: 1, fallback: 0 },
  { key: 'repeat_penalty', min: 0.5, max: 2, step: 0.01, inputMax: 5, fallback: 1.1 },
]

/** Whether every value of a preset is in the tuner now. */
export function matchesValues(values: ParamValues, wanted: ParamValues): boolean {
  return (Object.entries(wanted) as [ParamKey, number][]).every(([key, value]) => values[key] === value)
}

export function matchesPreset(values: ParamValues, preset: Preset): boolean {
  return matchesValues(values, preset.values)
}

/** The settings of a saved preset that the tuner edits; anything else is left out. */
export function presetValues(parameters: Readonly<Record<string, number | null | undefined>>): ParamValues {
  const values: ParamValues = {}
  for (const key of EDITED) {
    const value = parameters[key]
    if (typeof value === 'number' && Number.isFinite(value)) values[key] = value
  }
  return values
}
