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

/** What a setting does, typical values, and what it costs in GPU memory when it matters. */
export interface ParamHelp {
  text: string
  vram?: string
}

export const CONTEXT_HELP: ParamHelp = {
  text:
    'How much text the model keeps in view at once: your prompt, the conversation so far and its answer. ' +
    '4K–8K suits chat; 32K or more suits long documents and code.',
  vram:
    'Uses more VRAM as it grows: the context’s memory comes on top of the model’s, so doubling it can add several GB. ' +
    'If the total doesn’t fit, Ollama moves layers to system RAM and answers get much slower.',
}

export const GPU_HELP: ParamHelp = {
  text:
    'How many of the model’s layers run on the GPU; the rest run on the CPU from system RAM. ' +
    'Empty lets Ollama fit as many as it can; 0 runs everything on the CPU.',
  vram:
    'Each layer on the GPU takes VRAM. Forcing more than fit can make loading fail with an out-of-memory error; ' +
    'fewer layers free VRAM but slow the model down.',
}

export const SYSTEM_HELP: ParamHelp = {
  text: 'Instructions the model reads before every conversation. Leaving it empty keeps the model’s own system prompt.',
}

export interface SliderSpec {
  key: Exclude<ParamKey, 'num_ctx' | 'num_gpu'>
  label: string
  help: ParamHelp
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
    help: {
      text:
        'How freely the model picks each next word. 0–0.3 gives focused, repeatable answers for code and facts; ' +
        '0.7–1.0 suits chat and writing; above 1.2 answers start to wander.',
    },
    min: 0,
    max: 2,
    step: 0.05,
    inputMax: 5,
    fallback: 0.8,
  },
  {
    key: 'top_p',
    label: 'Top P',
    help: {
      text:
        'Considers only the likeliest words whose chances add up to this share: 0.9 keeps the top 90%. ' +
        '0.9–0.95 is typical; lower makes answers more focused.',
    },
    min: 0,
    max: 1,
    step: 0.01,
    inputMax: 1,
    fallback: 0.9,
  },
  {
    key: 'top_k',
    label: 'Top K',
    help: {
      text:
        'Considers only this many of the likeliest words at each step. 20–40 is typical; lower is more focused, ' +
        'and 0 removes the limit.',
    },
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
    help: {
      text:
        'Makes the model less likely to repeat words it just used. 1.0 turns it off; 1.05–1.15 is typical. ' +
        'Much higher and it avoids words it needs, such as names and code keywords.',
    },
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
