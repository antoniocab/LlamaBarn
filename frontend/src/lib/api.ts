// Typed client for the LlamaBarn API (backend/app/main.py). Every call goes to
// this same origin; the backend decides which Ollama server it talks to.

export interface Health {
  connected: boolean
  ollama_url: string
  version: string | null
  error: string | null
  app_version: string
}

export interface RunningModel {
  name: string
  size: number
  size_vram: number
  size_ram: number
  vram_percent: number
  family: string | null
  parameter_size: string | null
  quantization_level: string | null
  context_length: number | null
  expires_at: string | null
  /** Seconds until keep_alive unloads the model; negative while unloading. */
  expires_in: number | null
  keep_alive_forever: boolean
}

export interface RunningModels {
  models: RunningModel[]
  total_size: number
  total_vram: number
}

export interface LocalModel {
  name: string
  size: number
  digest: string | null
  modified_at: string | null
  family: string | null
  families: string[]
  parameter_size: string | null
  quantization_level: string | null
  format: string | null
  parent_model: string | null
  remote_host: string | null
}

export interface Models {
  models: LocalModel[]
  total_size: number
}

export type ParameterValue = string | number | boolean

export interface ModelDetails {
  name: string
  parameters: Record<string, ParameterValue | ParameterValue[]>
  system: string | null
  family: string | null
  parameter_size: string | null
  quantization_level: string | null
  format: string | null
  architecture: string | null
  /** Longest context the model was trained for. */
  context_length: number | null
  parameter_count: number | null
  capabilities: string[]
  modified_at: string | null
}

export interface TuneParameters {
  num_ctx?: number
  temperature?: number
  top_p?: number
  top_k?: number
  repeat_penalty?: number
  num_gpu?: number
}

export interface TuneRequest {
  model: string
  name: string
  parameters: TuneParameters
  system?: string
}

export interface PullEvent {
  status?: string
  digest?: string
  total?: number
  completed?: number
  error?: string
}

export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

const UNREACHABLE = 'Cannot reach the LlamaBarn server. Check that it is running.'

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

async function send(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  } catch (error) {
    if (isAbort(error)) throw error
    throw new ApiError(0, UNREACHABLE)
  }
  if (!response.ok) throw await errorFrom(response)
  return response
}

async function errorFrom(response: Response): Promise<ApiError> {
  let message = `The server answered ${response.status} ${response.statusText}`.trim()
  try {
    const data: unknown = await response.json()
    const detail = (data as { detail?: unknown } | null)?.detail
    if (typeof detail === 'string') {
      message = detail
    } else if (Array.isArray(detail)) {
      // FastAPI validation errors: [{ loc, msg, type }, ...]
      const messages = detail.map((item) => (item as { msg?: unknown }).msg).filter((m) => typeof m === 'string')
      if (messages.length) message = messages.join('; ')
    }
  } catch {
    // Not JSON: keep the status line.
  }
  return new ApiError(response.status, message)
}

async function json<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await send(path, method, body)
  return (await response.json()) as T
}

/**
 * Download a model, calling `onEvent` for each progress event. Resolves when
 * Ollama reports success; rejects with ApiError on failure, or with an
 * AbortError when `signal` aborts (which also stops the download in Ollama).
 */
async function pull(model: string, signal: AbortSignal, onEvent: (event: PullEvent) => void): Promise<void> {
  const response = await send('/api/models/pull', 'POST', { model }, signal)
  if (!response.body) throw new ApiError(0, 'This browser cannot read streamed responses.')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let succeeded = false
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += value
      let end: number
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('')
        if (!data) continue // heartbeat comment
        const event = JSON.parse(data) as PullEvent
        if (event.error) throw new ApiError(502, event.error)
        if (event.status === 'success') succeeded = true
        onEvent(event)
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (!succeeded) throw new ApiError(502, 'The download ended before Ollama confirmed it.')
}

export const api = {
  health: () => json<Health>('/api/health'),
  running: () => json<RunningModels>('/api/ps'),
  unload: (model: string) => json<{ status: string }>('/api/unload', 'POST', { model }),
  models: () => json<Models>('/api/models'),
  show: (model: string) => json<ModelDetails>('/api/models/show', 'POST', { model }),
  tune: (request: TuneRequest) => json<{ status: string; model: string }>('/api/models/tune', 'POST', request),
  remove: (model: string) => json<{ status: string }>('/api/models', 'DELETE', { model }),
  pull,
}
